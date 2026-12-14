import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { fromNotaFiscalRow, toNotaFiscalInsert } from '../lib/mappers'
import { useAuth } from './useAuth'
import type { NotaFiscalEmitida } from '../types/domain'

// Registro manual — hoje a emissão de NFS-e acontece fora do sistema (portal
// da prefeitura), então não há como capturar automaticamente. Preparado pra,
// quando a emissão por certificado digital sair dentro do ConectaGov, gravar
// direto aqui em vez de depender de alguém digitar manualmente.
export function useNotasFiscais() {
  const { user } = useAuth()
  const queryClient = useQueryClient()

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
  // (apaga os antigos e insere os novos) — mais simples que calcular
  // incrementalmente o que entrou/saiu, e o modal sempre manda a lista
  // completa de selecionados.
  const vincularTransacoes = useMutation({
    mutationFn: async ({ notaId, transactionIds }: { notaId: string; transactionIds: string[] }) => {
      if (!user) throw new Error('Usuário não autenticado')
      const { error: delError } = await supabase.from('notas_fiscais_vinculos').delete().eq('nota_fiscal_id', notaId)
      if (delError) throw delError
      if (transactionIds.length > 0) {
        const { error: insError } = await supabase
          .from('notas_fiscais_vinculos')
          .insert(transactionIds.map((transactionId) => ({ user_id: user.id, nota_fiscal_id: notaId, transaction_id: transactionId })))
        if (insError) throw insError
      }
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

  return {
    notasFiscais,
    isLoading: query.isLoading || vinculosQuery.isLoading,
    addNotaFiscal,
    updateNotaFiscal,
    deleteNotaFiscal,
    vincularTransacoes,
  }
}
