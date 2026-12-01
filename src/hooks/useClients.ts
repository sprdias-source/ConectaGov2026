import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { todayLocalISO } from '../lib/dateUtils'
import { supabase } from '../lib/supabase'
import { fromClientRow, toClientInsert, toTransactionInsert } from '../lib/mappers'
import type { Client, Transaction } from '../types/domain'
import { useAuth } from './useAuth'
import { useAuditLog } from './useAuditLog'

const QUERY_KEY = ['clients']

function statusForDate(dueDate: string): Transaction['status'] {
  const todayStr = todayLocalISO()
  return dueDate < todayStr ? 'Atrasado' : dueDate === todayStr ? 'Vence Hoje' : 'Pendente'
}

// Gera as parcelas de "Mensalidade Assessoria" para um cliente mensalista,
// a partir da data de início de pagamento (ou início de contrato, ou hoje),
// respeitando o dia de vencimento e o período contratado em meses.
function buildMensalidadeTransactions(client: Client): Partial<Transaction>[] {
  if (!client.isMensalista || !client.valorMensalidade || !client.periodoMeses) return []

  const dia = client.diaVencimento ?? 10
  const startDateStr = client.dataInicioPagamento || client.dataInicioContrato || client.dataCadastro || todayLocalISO()
  const [startYear, startMonth] = startDateStr.split('-').map(Number)

  const result: Partial<Transaction>[] = []
  for (let m = 0; m < client.periodoMeses; m++) {
    let year = startYear
    let month = startMonth - 1 + m // 0-based
    if (month > 11) {
      year += Math.floor(month / 12)
      month = month % 12
    }
    const dueDate = `${year}-${String(month + 1).padStart(2, '0')}-${String(Math.min(dia, 28)).padStart(2, '0')}`

    result.push({
      type: 'Receber',
      category: 'Mensalidade Assessoria',
      description: `Mensalidade Assessoria - Parcela ${m + 1}/${client.periodoMeses} - ${client.name}`,
      clientId: client.id,
      value: client.valorMensalidade,
      dueDate,
      paymentMethod: 'Boleto',
      status: statusForDate(dueDate),
      isProjected: true,
      projectionParentId: `proj-mensalidade-${client.id}`,
      projectionMonthNumber: m + 1,
    })
  }
  return result
}

// Substitui por completo as parcelas projetadas (ainda não pagas) de
// mensalidade de um cliente. Parcelas já pagas nunca são tocadas — isso
// preserva o histórico financeiro real mesmo se o usuário editar valor,
// período ou data de início depois de já existirem pagamentos.
async function syncMensalidadeTransactions(userId: string, client: Client): Promise<{ criadas: number; canceladas: number }> {
  // Descobre quais números de parcela já foram pagos, para não duplicar
  // numeração nem perder a referência deles ao reconstruir as pendentes.
  const { data: paidRows } = await supabase
    .from('transactions')
    .select('projection_month_number')
    .eq('client_id', client.id)
    .eq('category', 'Mensalidade Assessoria')
    .eq('status', 'Pago')
  const paidNumbers = new Set((paidRows ?? []).map((p) => p.projection_month_number))

  const { data: deletedRows } = await supabase
    .from('transactions')
    .delete()
    .eq('client_id', client.id)
    .eq('category', 'Mensalidade Assessoria')
    .neq('status', 'Pago')
    .select('id')
  const canceladas = deletedRows?.length ?? 0

  const allTxs = buildMensalidadeTransactions(client)
  const txs = allTxs.filter((t) => !paidNumbers.has(t.projectionMonthNumber ?? null))
  if (txs.length === 0) return { criadas: 0, canceladas }

  const { error } = await supabase
    .from('transactions')
    .insert(txs.map((t) => toTransactionInsert(t, userId)))
  if (error) throw error
  return { criadas: txs.length, canceladas }
}

// Só estes campos afetam o cálculo de buildMensalidadeTransactions — usado
// por updateClient (ver CORREÇÃO DE BUG abaixo) pra decidir se precisa
// mesmo reconstruir as parcelas pendentes de mensalidade, ou se a edição
// foi em outro campo qualquer (telefone, endereço, CNPJ...) sem nenhuma
// relação com elas.
const CAMPOS_MENSALIDADE: (keyof Client)[] = [
  'isMensalista', 'valorMensalidade', 'periodoMeses', 'diaVencimento',
  'dataInicioPagamento', 'dataInicioContrato', 'dataCadastro',
]

function camposMensalidadeMudaram(antigo: Client, novo: Client): boolean {
  return CAMPOS_MENSALIDADE.some((campo) => antigo[campo] !== novo[campo])
}

export function useClients() {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const { logEvent } = useAuditLog()

  const query = useQuery({
    queryKey: QUERY_KEY,
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('clients')
        .select('*')
        .order('name', { ascending: true })
      if (error) throw error
      return data.map(fromClientRow)
    },
  })

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: QUERY_KEY })
    queryClient.invalidateQueries({ queryKey: ['transactions'] })
  }

  const addClient = useMutation({
    mutationFn: async (client: Partial<Client>) => {
      if (!user) throw new Error('Usuário não autenticado')
      const { data, error } = await supabase
        .from('clients')
        .insert(toClientInsert(client, user.id))
        .select()
        .single()
      if (error) throw error
      const created = fromClientRow(data)
      const { criadas } = await syncMensalidadeTransactions(user.id, created)
      return { created, parcelas: criadas }
    },
    onSuccess: ({ created, parcelas }) => {
      invalidate()
      logEvent('Adicionou Cliente', `Cadastrou o cliente/órgão "${created.name}"${created.isMensalista ? ' como Mensalista' : ''}`)
      if (parcelas > 0) {
        logEvent('Projetou Mensalidades', `Gerou ${parcelas} parcela(s) de mensalidade a receber para "${created.name}"`)
      }
    },
  })

  const updateClient = useMutation({
    mutationFn: async (client: Client) => {
      if (!user) throw new Error('Usuário não autenticado')
      // CORREÇÃO DE BUG (achado da auditoria): syncMensalidadeTransactions
      // apaga e recria TODAS as parcelas pendentes de mensalidade — antes
      // isso rodava incondicionalmente em qualquer edição do cliente,
      // mesmo editando só o telefone. Se o usuário tivesse ajustado
      // manualmente a data/valor de uma parcela ainda pendente (negociação
      // pontual com o cliente), essa edição revertia o ajuste em silêncio.
      // Busca o estado ANTES da atualização pra comparar só os campos que
      // de fato entram no cálculo (CAMPOS_MENSALIDADE) — só resincroniza
      // se algum deles realmente mudou.
      const { data: antigoRow } = await supabase.from('clients').select('*').eq('id', client.id).single()
      const antigo = antigoRow ? fromClientRow(antigoRow) : null

      const { data, error } = await supabase
        .from('clients')
        .update(toClientInsert(client, client.userId))
        .eq('id', client.id)
        .select()
        .single()
      if (error) throw error
      const updated = fromClientRow(data)

      if (antigo && !camposMensalidadeMudaram(antigo, updated)) {
        return { updated, parcelas: 0 }
      }
      const { criadas } = await syncMensalidadeTransactions(user.id, updated)
      return { updated, parcelas: criadas }
    },
    onSuccess: ({ updated, parcelas }) => {
      invalidate()
      logEvent('Editou Cliente', `Atualizou dados do cliente "${updated.name}"`)
      if (parcelas > 0) {
        logEvent('Reprojetou Mensalidades', `Atualizou as parcelas de mensalidade pendentes de "${updated.name}" (${parcelas} parcela(s))`)
      }
    },
  })

  const deleteClient = useMutation({
    mutationFn: async (client: Client) => {
      const { error } = await supabase.from('clients').delete().eq('id', client.id)
      if (error) throw error
      return client
    },
    onSuccess: (deleted) => {
      // Licitações, oportunidades, empenhos e contratos são apagados em
      // cascata pelo próprio banco (ON DELETE CASCADE). Transações NÃO são
      // mais apagadas junto (migration 035 trocou pra ON DELETE SET NULL) —
      // sobrevivem como histórico financeiro, só perdem o vínculo
      // (client_id/bidding_id/empenho_id viram null). Por isso ainda
      // invalidamos a query de transactions (o valor de client_id delas
      // mudou), mas o texto do log não pode mais dizer que elas foram
      // removidas.
      // CORREÇÃO DE BUG (achado da simulação): faltava invalidar
      // 'opportunities' e 'contracts' — como as duas também são apagadas em
      // cascata no banco, sem isso a tela de Oportunidades (e a de
      // Contratos) continuava mostrando a linha "fantasma" do registro já
      // excluído até algum outro evento forçar um refetch.
      queryClient.invalidateQueries({ queryKey: ['clients'] })
      queryClient.invalidateQueries({ queryKey: ['biddings'] })
      queryClient.invalidateQueries({ queryKey: ['opportunities'] })
      queryClient.invalidateQueries({ queryKey: ['transactions'] })
      queryClient.invalidateQueries({ queryKey: ['empenhos'] })
      queryClient.invalidateQueries({ queryKey: ['contracts'] })
      logEvent('Excluiu Cliente', `Removeu o cadastro do cliente/órgão "${deleted.name}". Licitações, oportunidades, empenhos e contratos vinculados foram removidos automaticamente; transações já lançadas foram preservadas, só perdendo o vínculo com o cliente.`)
    },
  })

  // Inativa (ou reativa) o cliente sem apagar nada — preserva 100% do
  // histórico financeiro. É a alternativa segura à exclusão definitiva.
  const toggleClientActive = useMutation({
    mutationFn: async ({ client, isActive }: { client: Client; isActive: boolean }) => {
      const { data, error } = await supabase
        .from('clients')
        .update({ is_active: isActive })
        .eq('id', client.id)
        .select()
        .single()
      if (error) throw error
      const updated = fromClientRow(data)
      // CORREÇÃO DE BUG (achado da simulação): inativar um cliente
      // mensalista no meio do contrato não cancelava as parcelas de
      // mensalidade ainda pendentes — elas continuavam vencendo e
      // aparecendo normalmente em Transações/Fluxo de Caixa mesmo com o
      // cliente marcado como inativo. Mesma função que já zera as parcelas
      // pendentes ao editar valor/período/data (preserva as já pagas).
      let parcelasCanceladas = 0
      if (!isActive && updated.isMensalista) {
        parcelasCanceladas = (await syncMensalidadeTransactions(updated.userId, { ...updated, isMensalista: false })).canceladas
      }
      return { updated, parcelasCanceladas }
    },
    onSuccess: ({ updated, parcelasCanceladas }) => {
      invalidate()
      logEvent(
        updated.isActive ? 'Reativou Cliente' : 'Inativou Cliente',
        `${updated.isActive ? 'Reativou' : 'Inativou'} o cliente/órgão "${updated.name}"`
      )
      if (parcelasCanceladas > 0) {
        logEvent('Cancelou Mensalidades', `Cancelou ${parcelasCanceladas} parcela(s) de mensalidade ainda pendente(s) de "${updated.name}" ao inativá-lo`)
      }
    },
  })

  // Verifica se o cliente tem histórico financeiro real (qualquer
  // transação já paga) e/ou contratos jurídicos gerados — usado pra
  // decidir se o alerta de exclusão precisa do aviso mais forte sobre
  // perda de dados. Contratos entram aqui porque contracts.client_id tem
  // ON DELETE CASCADE (migration 001): excluir o cliente apaga o texto
  // jurídico completo do contrato sem nenhum aviso, se não checarmos.
  const checkClientHasFinancialHistory = async (clientId: string): Promise<{ hasFinancialHistory: boolean; hasContracts: boolean }> => {
    const [{ count: txCount, error: txError }, { count: contractCount, error: contractError }] = await Promise.all([
      supabase.from('transactions').select('id', { count: 'exact', head: true }).eq('client_id', clientId).eq('status', 'Pago'),
      supabase.from('contracts').select('id', { count: 'exact', head: true }).eq('client_id', clientId),
    ])
    // Se alguma consulta falhar (rede, RLS, timeout), assume que HÁ
    // histórico/contrato — é o lado seguro do erro: melhor mostrar o aviso
    // forte de exclusão à toa do que deixar passar batido um cliente com
    // dinheiro já recebido ou contrato jurídico gerado.
    return {
      hasFinancialHistory: txError ? true : (txCount ?? 0) > 0,
      hasContracts: contractError ? true : (contractCount ?? 0) > 0,
    }
  }

  return {
    clients: query.data ?? [],
    isLoading: query.isLoading,
    error: query.error,
    addClient,
    updateClient,
    deleteClient,
    toggleClientActive,
    checkClientHasFinancialHistory,
  }
}
