import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { fromClientDocumentRow } from '../lib/mappers'
import { enviarParaDrive, baixarDoDrive, excluirNoDrive, ehArquivoDrive } from '../lib/driveStorage'
import { mensagemDeErro } from '../lib/errors'
import { useAuth } from './useAuth'
import { todayLocalISO } from '../lib/dateUtils'
import { CERT_CONFIG } from '../types/domain'
import type { ClientDocument, DocumentTipo, DocumentStatus } from '../types/domain'

const QUERY_KEY = ['client_documents']

// Calcula o status real de uma certidão com base na validade e no alerta
// configurado (padrão: 15 dias de antecedência antes de considerar crítico).
export function calcDocStatus(dataValidade: string | null, alertaDias = 15): DocumentStatus {
  if (!dataValidade) return 'pendente'
  const today = new Date(todayLocalISO() + 'T00:00:00')
  const validade = new Date(dataValidade + 'T00:00:00')
  const diffDays = Math.floor((validade.getTime() - today.getTime()) / (1000 * 60 * 60 * 24))
  if (diffDays < 0) return 'vencido'
  if (diffDays <= alertaDias) return 'vencendo'
  return 'valido'
}

// Janela de alerta (dias antes do vencimento pra virar "vencendo") varia
// por tipo de certidão padrão — CERT_CONFIG define, por exemplo, 10 dias
// pro FGTS (validade curta, 30 dias) contra 15 dos outros 6 tipos. Vários
// lugares que chamam calcDocStatus com um ClientDocument em mãos usavam o
// default de 15 sem olhar o tipo, fazendo a mesma certidão aparecer
// "válida" numa tela e "vencendo" em outra no mesmo dia. Documento
// 'manual' não tem entrada em CERT_CONFIG (não é um dos 7 tipos padrão) —
// usa o mesmo default de calcDocStatus.
export function alertaDiasDoTipo(tipo: DocumentTipo): number {
  return tipo === 'manual' ? 15 : CERT_CONFIG[tipo].alertaDias
}

// Retorna quantos dias restam de validade de uma certidão (-N se vencida)
export function diasRestantes(dataValidade: string | null): number | null {
  if (!dataValidade) return null
  const today = new Date(todayLocalISO() + 'T00:00:00')
  const validade = new Date(dataValidade + 'T00:00:00')
  return Math.floor((validade.getTime() - today.getTime()) / (1000 * 60 * 60 * 24))
}

export function useClientDocuments(clientId?: string) {
  const { user } = useAuth()
  const queryClient = useQueryClient()

  const query = useQuery({
    queryKey: [...QUERY_KEY, clientId],
    enabled: !!user && !!clientId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('client_documents')
        .select('*')
        .eq('client_id', clientId!)
        .order('tipo')
      if (error) throw error
      return data.map(fromClientDocumentRow)
    },
  })

  // Subir/atualizar uma certidão dispara um trigger no banco
  // (trg_compliance_apos_documento, migration 036) que atualiza direto
  // bidding_checklist_items (marca item como atendido, sincroniza prazo)
  // — sem invalidar essa query aqui, a aba Checklist de uma licitação podia
  // ficar mostrando um item como pendente por até 60s (staleTime) mesmo já
  // resolvido no banco, até um refresh manual.
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: QUERY_KEY })
    queryClient.invalidateQueries({ queryKey: ['bidding_checklist_items'] })
  }

  const upsertDocument = useMutation({
    mutationFn: async (doc: {
      tipo: DocumentTipo
      nome: string
      storagePath?: string | null
      dataEmissao?: string | null
      dataValidade?: string | null
      autoRenovavel?: boolean
      observacoes?: string | null
      pasta?: string | null
    }) => {
      if (!user || !clientId) throw new Error('Não autenticado')
      const status = calcDocStatus(doc.dataValidade ?? null, alertaDiasDoTipo(doc.tipo))
      const payload = {
        user_id: user.id,
        client_id: clientId,
        tipo: doc.tipo,
        nome: doc.nome,
        storage_path: doc.storagePath ?? null,
        data_emissao: doc.dataEmissao ?? null,
        data_validade: doc.dataValidade ?? null,
        status,
        auto_renovavel: doc.autoRenovavel ?? false,
        observacoes: doc.observacoes ?? null,
        pasta: doc.pasta ?? null,
      }
      // Documentos 'manual' podem ter vários por cliente (Contrato Social,
      // Atestado Técnico, CREA/CAU...) e todos compartilham tipo='manual' —
      // usar upsert com onConflict em (user_id, client_id, tipo) faria um
      // novo documento manual sobrescrever o registro do anterior no banco
      // (o arquivo no Storage não some, mas a referência dele sim). Por
      // isso, 'manual' sempre gera uma linha nova (insert simples); só as 7
      // certidões automáticas (uma por tipo por cliente, de verdade) usam o
      // upsert, pra sobrescrever a certidão anterior ao renovar.
      // O banco só tem uma constraint de unicidade não-condicional em
      // (user_id, client_id, tipo_dedup) — tipo_dedup é NULL pra 'manual'
      // (Postgres trata cada NULL como distinto, então múltiplos manuais
      // convivem), e igual a `tipo` pras 7 certidões automáticas (onde uma
      // unicidade de verdade é esperada). Ver migração 011.
      const { data, error } = doc.tipo === 'manual'
        ? await supabase.from('client_documents').insert(payload).select('id').single()
        : await supabase.from('client_documents').upsert(payload, { onConflict: 'user_id,client_id,tipo_dedup' }).select('id').single()
      if (error) throw error
      return data.id as string
    },
    onSuccess: invalidate,
  })

  const uploadAndSave = useMutation({
    mutationFn: async ({
      file, tipo, nome, dataEmissao, dataValidade, observacoes, pasta,
    }: {
      file: File
      tipo: DocumentTipo
      nome: string
      dataEmissao?: string | null
      dataValidade?: string | null
      observacoes?: string | null
      pasta?: string | null
    }) => {
      if (!user || !clientId) throw new Error('Não autenticado')
      const ext = file.name.split('.').pop() ?? 'pdf'
      // A policy de Storage do bucket 'client-documents' exige que o
      // primeiro segmento do caminho seja owner_efetivo(auth.uid()), não
      // o uid de quem está logado — pra um membro de equipe (não-dono)
      // essas duas coisas são diferentes. Sem resolver isso aqui, o upload
      // de um membro convidado sempre falhava com 403 no Storage, mesmo já
      // tendo acesso de edição liberado em Cadastros.
      const { data: ownerId, error: ownerError } = await supabase.rpc('owner_efetivo', { usuario_id: user.id })
      if (ownerError) throw ownerError
      // Tipos de certidão automática (cndt, cnd_federal, etc.) só têm UM
      // documento por cliente — nome estável, sobrescreve o antigo
      // automaticamente ao renovar. Documentos 'manual' podem ter vários
      // por cliente (Contrato Social, Atestado Técnico...) — precisam de
      // nome único cada, senão um novo envio apagaria um documento
      // diferente sem querer.
      const path = tipo === 'manual'
        ? `${ownerId}/${clientId}/${tipo}/${Date.now()}.${ext}`
        : `${ownerId}/${clientId}/${tipo}.${ext}`
      // Cada etapa tem sua própria rede (upload no Drive, depois insert/
      // upsert no Postgrest) — sem esse prefixo por etapa, um erro de rede
      // aparece como "Failed to fetch" cru e não dá pra saber qual das duas
      // falhou só olhando o toast no celular, sem console. Erros do
      // Postgrest não são instância de Error (são objetos simples com
      // .message), então String(err) sozinho vira "[object Object]".
      let storagePath: string
      try {
        storagePath = await enviarParaDrive(file, path)
      } catch (err) {
        throw new Error(`Envio do arquivo falhou — ${mensagemDeErro(err)}`)
      }
      let id: string
      try {
        id = await upsertDocument.mutateAsync({
          tipo, nome, storagePath, dataEmissao, dataValidade,
          autoRenovavel: false, observacoes, pasta,
        })
      } catch (err) {
        // CORREÇÃO DE BUG (achado da auditoria): sem isso, um upload que
        // tinha sucesso no Drive mas falhava ao gravar o registro (rede,
        // RLS) deixava o arquivo órfão lá pra sempre, sem nenhuma referência
        // no banco pra encontrar ou limpar depois — mesmo padrão de rollback
        // que useAttachedFiles.ts já faz nesse mesmo cenário.
        await (ehArquivoDrive(storagePath)
          ? excluirNoDrive('client_documents', storagePath)
          : supabase.storage.from('client-documents').remove([storagePath])
        ).catch(() => {})
        throw new Error(`Arquivo enviado, mas falhou ao salvar o registro — ${mensagemDeErro(err)}`)
      }
      return { path: storagePath, id }
    },
    onSuccess: invalidate,
  })

  const deleteDocument = useMutation({
    mutationFn: async (doc: ClientDocument) => {
      // Apaga primeiro o REGISTRO no banco (o trigger da migração 041 já
      // desvincula qualquer item de checklist que dependia dele) — só
      // depois de confirmado é que o arquivo de verdade é apagado no
      // Drive/Storage. Nessa ordem, se o passo do arquivo falhar, o pior
      // caso é um arquivo órfão consumindo espaço — nunca um registro
      // apontando pra um arquivo que já não existe mais.
      const { error } = await supabase.from('client_documents').delete().eq('id', doc.id)
      if (error) throw error

      if (doc.storagePath) {
        if (ehArquivoDrive(doc.storagePath)) {
          await excluirNoDrive('client_documents', doc.storagePath)
        } else {
          await supabase.storage.from('client-documents').remove([doc.storagePath])
        }
      }
    },
    onSuccess: invalidate,
  })

  const getDownloadUrl = async (storagePath: string) => {
    if (ehArquivoDrive(storagePath)) {
      return baixarDoDrive('client_documents', storagePath)
    }
    const { data, error } = await supabase.storage
      .from('client-documents')
      .createSignedUrl(storagePath, 60 * 10) // 10 minutos
    if (error) throw error
    return data.signedUrl
  }

  return {
    documents: query.data ?? [],
    isLoading: query.isLoading,
    upsertDocument,
    uploadAndSave,
    deleteDocument,
    getDownloadUrl,
  }
}

// Busca as certidões de TODOS os clientes de uma vez — usado pela Central
// de Prazos e pelo badge de alertas na sidebar, onde a visão precisa ser
// consolidada em vez de por cliente individual.
export function useAllClientDocuments() {
  const { user } = useAuth()

  const query = useQuery({
    queryKey: [...QUERY_KEY, 'all'],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('client_documents')
        .select('*')
        .order('data_validade', { ascending: true })
      if (error) throw error
      return data.map(fromClientDocumentRow)
    },
  })

  return {
    documents: query.data ?? [],
    isLoading: query.isLoading,
  }
}
