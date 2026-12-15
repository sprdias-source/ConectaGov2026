import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { fromNotaFiscalRow, toNotaFiscalInsert, toFileInsert } from '../lib/mappers'
import { enviarParaDrive, excluirNoDrive, ehArquivoDrive } from '../lib/driveStorage'
import { validateFileBeforeUpload } from './useAttachedFiles'
import { todayLocalISO } from '../lib/dateUtils'
import { useAuth } from './useAuth'
import { useToast } from './useToast'
import type { NotaFiscalEmitida } from '../types/domain'

// Mesmo raciocínio de useExtracaoItensEdital: se a Edge Function travar
// (container reciclado, etc.) antes de gravar o resultado, a nota fica presa
// em 'processando' pra sempre, com o spinner da revisão girando sem fim e
// sem nenhum jeito de escapar além de notar o "Rascunho" na lista e excluir
// por lá. Esse limite tem a mesma folga usada em useExtracaoItensEdital
// sobre o próprio orçamento de tempo da function (135s).
const LIMITE_PROCESSANDO_MS = 3 * 60 * 1000

// Registro manual — hoje a emissão de NFS-e acontece fora do sistema (portal
// da prefeitura), então não há como capturar automaticamente. Preparado pra,
// quando a emissão por certificado digital sair dentro do ConectaGov, gravar
// direto aqui em vez de depender de alguém digitar manualmente.
export function useNotasFiscais() {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const { showToast } = useToast()

  const query = useQuery({
    queryKey: ['notas_fiscais_emitidas'],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('notas_fiscais_emitidas')
        .select('*')
        .order('data_emissao', { ascending: false })
      if (error) throw error
      return data
    },
    // Só liga o polling enquanto alguma nota estiver com o PDF sendo lido
    // pela IA (Extrair-nota-fiscal roda em segundo plano) — mesma ideia de
    // useExtracaoItensEdital, mas aqui direto na lista em vez de uma tabela
    // de status à parte, já que a extração grava na própria linha da nota.
    // Pára de insistir depois de LIMITE_PROCESSANDO_MS sem atualização —
    // sem isso, uma extração travada mantinha o polling rodando pra sempre.
    refetchInterval: (q) => {
      const processando = (q.state.data ?? []).filter((r) => r.extracao_status === 'processando')
      if (processando.length === 0) return false
      const maisAntiga = Math.min(...processando.map((r) => new Date(r.updated_at).getTime()))
      return Date.now() - maisAntiga > LIMITE_PROCESSANDO_MS ? false : 3000
    },
    refetchIntervalInBackground: true,
  })

  // Vínculo múltiplo (migration 069): uma nota fiscal pode cobrir vários
  // lançamentos de Contas a Receber — tabela à parte, uma linha por par
  // nota/lançamento. Consultada junto e combinada abaixo em `notasFiscais`.
  const vinculosQuery = useQuery({
    queryKey: ['notas_fiscais_vinculos'],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase.from('notas_fiscais_vinculos').select('nota_fiscal_id, transaction_id')
      if (error) throw error
      return data
    },
  })

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['notas_fiscais_emitidas'] })
    queryClient.invalidateQueries({ queryKey: ['notas_fiscais_vinculos'] })
    // useNotaFiscalAnexos (useAttachedFiles.ts) — sem isso, o botão "ver PDF"
    // podia ficar faltando na própria tela que acabou de importar o anexo,
    // até algo externo (blur/focus da aba) forçar um novo fetch.
    queryClient.invalidateQueries({ queryKey: ['attached_files', 'por-nota-fiscal'] })
  }

  const addNotaFiscal = useMutation({
    mutationFn: async (n: Partial<NotaFiscalEmitida>) => {
      if (!user) throw new Error('Usuário não autenticado')
      const { error } = await supabase.from('notas_fiscais_emitidas').insert(toNotaFiscalInsert(n, user.id))
      if (error) throw error
    },
    onSuccess: invalidate,
  })

  const updateNotaFiscal = useMutation({
    mutationFn: async (n: NotaFiscalEmitida) => {
      const { error } = await supabase.from('notas_fiscais_emitidas').update(toNotaFiscalInsert(n, n.userId)).eq('id', n.id)
      if (error) throw error
    },
    onSuccess: invalidate,
  })

  const deleteNotaFiscal = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('notas_fiscais_emitidas').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: invalidate,
  })

  // Substitui o conjunto inteiro de vínculos de uma nota pelos ids passados
  // — delegado à function substituir_vinculos_nota_fiscal (migration 071),
  // que faz o DELETE+INSERT como uma única chamada atômica no banco. Antes
  // disso eram dois comandos separados daqui mesmo (delete, depois insert);
  // duas abas vinculando a mesma nota quase ao mesmo tempo podiam intercalar
  // e deixar a nota com ZERO vínculos sem nenhum erro visível — o onError
  // abaixo também cobre esse buraco (não existia toast nenhum de falha).
  const vincularTransacoes = useMutation({
    mutationFn: async ({ notaId, transactionIds }: { notaId: string; transactionIds: string[] }) => {
      if (!user) throw new Error('Usuário não autenticado')
      const { error } = await supabase.rpc('substituir_vinculos_nota_fiscal', {
        p_nota_fiscal_id: notaId,
        p_transaction_ids: transactionIds,
      })
      if (error) throw error
    },
    onSuccess: invalidate,
    onError: (error) => {
      showToast(error instanceof Error ? error.message : 'Falha ao vincular os recebimentos.', 'error')
    },
  })

  // Apaga o(s) anexo(s) físicos (Drive/Storage) e o registro em
  // attached_files de uma nota — usado tanto pro cancelamento explícito
  // quanto pro desfazer em caso de falha síncrona na importação, pra nunca
  // deixar PDF órfão apontando pra uma nota que não existe mais.
  const apagarAnexosDaNota = async (notaId: string) => {
    const { data: anexos, error: anexosError } = await supabase
      .from('attached_files').select('storage_path').eq('entity_type', 'nota_fiscal').eq('entity_id', notaId)
    if (anexosError) throw anexosError
    for (const anexo of anexos ?? []) {
      if (ehArquivoDrive(anexo.storage_path)) {
        await excluirNoDrive('attached_files', anexo.storage_path).catch(() => {})
      } else {
        await supabase.storage.from('client-documents').remove([anexo.storage_path])
      }
    }
    await supabase.from('attached_files').delete().eq('entity_type', 'nota_fiscal').eq('entity_id', notaId)
  }

  // Cria a nota já como rascunho, sobe o PDF pro mesmo anexo genérico
  // (attached_files) que o resto do sistema usa, e dispara a leitura por IA
  // em segundo plano — se qualquer passo falhar antes da function responder
  // "started", desfaz tudo (nota + anexo, incluindo o arquivo físico já
  // enviado ao Drive se já tiver chegado a esse ponto) pra não deixar
  // rascunho órfão nem PDF órfão pra trás. Se a function já respondeu mas a
  // leitura falhar depois (assíncrono), ela mesma marca extracao_status=
  // 'erro' na nota — isso aqui não cobre esse caso, só a etapa síncrona de
  // disparo.
  const importarNotaFiscalPdf = useMutation({
    mutationFn: async (file: File) => {
      if (!user) throw new Error('Usuário não autenticado')
      const erroValidacao = validateFileBeforeUpload(file)
      if (erroValidacao) throw new Error(erroValidacao)

      const hoje = todayLocalISO()
      const { data: rascunho, error: insertError } = await supabase
        .from('notas_fiscais_emitidas')
        .insert(toNotaFiscalInsert({ dataEmissao: hoje, competencia: hoje.slice(0, 7), valor: 0, status: 'rascunho', extracaoStatus: 'processando' }, user.id))
        .select('id')
        .single()
      if (insertError) throw insertError
      const notaId = rascunho.id as string

      try {
        const { data: ownerId, error: ownerError } = await supabase.rpc('owner_efetivo', { usuario_id: user.id })
        if (ownerError) throw ownerError
        const ext = file.name.split('.').pop() ?? 'pdf'
        const path = `${ownerId}/nota_fiscal/${notaId}/${Date.now()}.${ext}`
        const storagePath = await enviarParaDrive(file, path)

        const { error: fileError } = await supabase.from('attached_files').insert(
          toFileInsert({ name: file.name, sizeBytes: file.size, mimeType: file.type || null, storagePath, category: 'Nota Fiscal', entityType: 'nota_fiscal', entityId: notaId }, user.id)
        )
        if (fileError) {
          await excluirNoDrive('attached_files', storagePath).catch(() => {})
          throw fileError
        }

        const { error: funcError } = await supabase.functions.invoke('Extrair-nota-fiscal', { body: { notaFiscalId: notaId } })
        if (funcError) throw funcError
      } catch (err) {
        // Antes só apagava a nota — se o upload e o insert em attached_files
        // já tivessem dado certo e o erro fosse só no invoke da function (ex:
        // rede instável), o anexo ficava órfão (arquivo no Drive + linha em
        // attached_files apontando pra uma nota que acabou de deixar de
        // existir). apagarAnexosDaNota cobre os dois casos: quando ainda não
        // havia anexo nenhum (não encontra nada, não faz nada) e quando já
        // havia (apaga arquivo físico + registro).
        await apagarAnexosDaNota(notaId).catch(() => {})
        await supabase.from('notas_fiscais_emitidas').delete().eq('id', notaId)
        throw err
      }

      return notaId
    },
    onSuccess: invalidate,
  })

  // Descarta um rascunho importado por PDF (botão "Cancelar" na revisão, ou
  // quando a leitura deu erro e o usuário prefere desistir) — apaga o anexo
  // físico (Drive/Storage) e o registro em attached_files antes da nota, pra
  // nunca deixar arquivo órfão sem nenhuma linha apontando pra ele.
  const cancelarImportacao = useMutation({
    mutationFn: async (notaId: string) => {
      await apagarAnexosDaNota(notaId)
      const { error } = await supabase.from('notas_fiscais_emitidas').delete().eq('id', notaId)
      if (error) throw error
    },
    onSuccess: invalidate,
  })

  const vinculosPorNota = new Map<string, string[]>()
  for (const v of vinculosQuery.data ?? []) {
    const lista = vinculosPorNota.get(v.nota_fiscal_id) ?? []
    lista.push(v.transaction_id)
    vinculosPorNota.set(v.nota_fiscal_id, lista)
  }
  const notasFiscais: NotaFiscalEmitida[] = (query.data ?? []).map((r) => fromNotaFiscalRow(r, vinculosPorNota.get(r.id) ?? []))

  // Tique de 5s só enquanto algo está em 'processando', pra recalcular
  // "travado" sem depender de um novo fetch — mesmo padrão de
  // useExtracaoItensEdital.
  const temProcessando = notasFiscais.some((n) => n.extracaoStatus === 'processando')
  const [agora, setAgora] = useState(() => Date.now())
  useEffect(() => {
    if (!temProcessando) return
    const id = setInterval(() => setAgora(Date.now()), 5000)
    return () => clearInterval(id)
  }, [temProcessando])

  const notasTravadasIds = new Set(
    notasFiscais
      .filter((n) => n.extracaoStatus === 'processando' && agora - new Date(n.updatedAt).getTime() > LIMITE_PROCESSANDO_MS)
      .map((n) => n.id)
  )

  return {
    notasFiscais,
    isLoading: query.isLoading || vinculosQuery.isLoading,
    addNotaFiscal,
    updateNotaFiscal,
    deleteNotaFiscal,
    vincularTransacoes,
    importarNotaFiscalPdf,
    cancelarImportacao,
    notasTravadasIds,
  }
}
