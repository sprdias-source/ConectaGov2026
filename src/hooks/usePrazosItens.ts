import { useMemo } from 'react'
import { useBiddings } from './useBiddings'
import { useClients } from './useClients'
import { useTransactions, diasDesdeLiquidacaoPrefeitura, isRepasseAtrasado } from './useTransactions'
import { useAllBiddingChecklistItems } from './useBiddingChecklist'
import { useAllClientDocuments, calcDocStatus, alertaDiasDoTipo, diasRestantes } from './useClientDocuments'
import { useAllClientPlatforms, calcPlatformStatus, diasParaVencer } from './useClientPlatforms'
import { usePlatforms } from './usePlatforms'
import { useOpportunities, calcOpportunityStatus, diasParaSessao } from './useOpportunities'
import { useEmpenhos, calcEmpenhoVencimentoStatus, diasParaVencerEmpenho, statusExibidoEmpenho } from './useEmpenhos'
import { CERT_CONFIG } from '../types/domain'
import { todayLocalISO } from '../lib/dateUtils'

export type ItemPrazo = {
  key: string
  tipo: 'Pregão' | 'Certidão' | 'Financeiro' | 'Plataforma' | 'Oportunidade' | 'Empenho' | 'Repasse'
  titulo: string
  subtitulo: string
  data: string
  dias: number
  valor?: number
  // Rota que leva direto pra tela onde esse prazo pode ser resolvido —
  // cada tipo aponta pra um lugar diferente (ver comentários no useMemo
  // abaixo).
  link: string
}

// Janela de antecedência pra considerar um pregão "próximo" — mesma lógica
// de urgência usada nas certidões (15 dias), pra manter consistência.
const JANELA_PREGOES_DIAS = 15

// Monta a lista completa de prazos do sistema inteiro (pregões, certidões,
// financeiro, plataformas, oportunidades, empenhos e repasses). Extraído de
// CentralPrazosPage.tsx pra ser reaproveitado pelas duas telas em que a
// Central de Prazos foi dividida (Documentação e Financeiro) sem duplicar a
// lógica de apuração — cada tela só filtra por `tipo` depois.
export function usePrazosItens() {
  const { biddings, isLoading: loadingBiddings } = useBiddings()
  const { clients } = useClients()
  const { transactions, isLoading: loadingTransactions } = useTransactions()
  const { documents, isLoading: loadingDocuments } = useAllClientDocuments()
  const { items: allChecklistItems, isLoading: loadingChecklist } = useAllBiddingChecklistItems()
  const { clientPlatforms, isLoading: loadingPlatforms } = useAllClientPlatforms()
  const { platforms } = usePlatforms()
  const { opportunities, isLoading: loadingOpportunities } = useOpportunities()
  const { empenhos, isLoading: loadingEmpenhos } = useEmpenhos()

  const clientName = (id: string | null) => id ? (clients.find((c) => c.id === id)?.name ?? 'Cliente removido') : 'Sem cliente definido'

  const itens = useMemo(() => {
    const hoje = todayLocalISO()
    const lista: ItemPrazo[] = []

    // Pregões em andamento com data de abertura próxima
    for (const b of biddings) {
      if (!b.isActive || b.status !== 'Em Andamento') continue
      const dias = Math.floor(
        (new Date(b.dataAbertura + 'T00:00:00').getTime() - new Date(hoje + 'T00:00:00').getTime())
        / (1000 * 60 * 60 * 24)
      )
      if (dias > JANELA_PREGOES_DIAS) continue
      lista.push({
        key: `bidding-${b.id}`,
        tipo: 'Pregão',
        titulo: b.objeto,
        subtitulo: `${clientName(b.clientId)} — ${b.orgao}`,
        data: b.dataAbertura,
        dias,
        link: `/licitacoes/${b.id}`,
      })
    }

    // Certidões vencendo ou já vencidas — mas se a certidão está vinculada
    // (via checklist) a uma licitação ativa com sessão marcada, o prazo que
    // importa de verdade é a DATA DA SESSÃO, não o padrão genérico de 15
    // dias: de nada adianta a certidão "ainda não estar vencendo" se ela
    // expira antes da disputa acontecer.
    for (const doc of documents) {
      const label = doc.tipo === 'manual' ? doc.nome : CERT_CONFIG[doc.tipo]?.label ?? doc.nome

      // Quando o cliente tem MAIS DE UMA licitação ativa pedindo o mesmo
      // tipo de certidão, cada uma corre o próprio risco de forma
      // independente — uma certidão pode estar tranquila pra sessão mais
      // próxima e ainda assim vencer ANTES da sessão de uma licitação mais
      // distante. Antes, só a candidata de sessão mais próxima era avaliada
      // (via .reduce()) e um `continue` prematuro descartava as demais sem
      // checar nenhuma — escondendo o risco real de uma segunda sessão que
      // a mesma certidão vencida também afeta.
      const candidatasVinculadas = doc.tipo !== 'manual'
        ? biddings.filter((b) =>
            b.isActive && b.status === 'Em Andamento' && b.clientId === doc.clientId && b.dataAbertura >= hoje &&
            // Item marcado "não aplicável" (ver marcarNaoAplicavel em
            // useBiddingChecklist.ts) não exige mais essa certidão — sem
            // este filtro, a mesma checagem que calcularHabilitacao já
            // ignora (obrigatorio && !naoAplicavel) gerava aqui um alarme
            // falso vinculando a certidão a uma licitação que na prática
            // não precisa dela.
            allChecklistItems.some((i) => i.biddingId === b.id && i.clientDocumentTipo === doc.tipo && !i.naoAplicavel)
          )
        : []

      if (candidatasVinculadas.length > 0) {
        for (const biddingVinculada of candidatasVinculadas) {
          const diasAteSessao = Math.floor(
            (new Date(biddingVinculada.dataAbertura + 'T00:00:00').getTime() - new Date(hoje + 'T00:00:00').getTime())
            / (1000 * 60 * 60 * 24)
          )
          const statusVsSessao = calcDocStatus(doc.dataValidade, diasAteSessao)
          if (statusVsSessao !== 'vencendo' && statusVsSessao !== 'vencido') continue
          const venceAntesDaSessao = !!doc.dataValidade && doc.dataValidade < biddingVinculada.dataAbertura
          lista.push({
            key: `doc-${doc.id}-${biddingVinculada.id}`,
            tipo: 'Certidão',
            titulo: label,
            subtitulo: venceAntesDaSessao
              ? `${clientName(doc.clientId)} — vence antes da sessão de "${biddingVinculada.objeto.slice(0, 40)}"`
              : `${clientName(doc.clientId)} — vinculada à sessão de "${biddingVinculada.objeto.slice(0, 40)}"`,
            data: doc.dataValidade ?? hoje,
            dias: diasRestantes(doc.dataValidade) ?? 0,
            // Vinculada a uma sessão: o lugar certo pra resolver é o
            // checklist DAQUELA licitação, não o repositório genérico do
            // cliente — é lá que o vínculo é cobrado.
            link: `/licitacoes/${biddingVinculada.id}?aba=checklist`,
          })
        }
        continue
      }

      // Recalcula pela data de validade em vez de confiar na coluna
      // `status` gravada no banco — ela só é escrita no momento do
      // upload/upsert e nunca é atualizada depois, então uma certidão
      // avulsa (sem sessão vinculada) salva como "válido" meses atrás
      // nunca aparecia aqui de novo, mesmo já tendo vencido de verdade.
      const statusAtual = calcDocStatus(doc.dataValidade, alertaDiasDoTipo(doc.tipo))
      if (statusAtual !== 'vencendo' && statusAtual !== 'vencido') continue
      lista.push({
        key: `doc-${doc.id}`,
        tipo: 'Certidão',
        titulo: label,
        subtitulo: clientName(doc.clientId),
        data: doc.dataValidade ?? hoje,
        dias: diasRestantes(doc.dataValidade) ?? 0,
        // Sem sessão vinculada: o lugar certo é o repositório do cliente
        // em Cadastros, já com o cliente selecionado.
        link: `/cadastros?tab=documentos&clientId=${doc.clientId}`,
      })
    }

    // Contas a pagar/receber vencidas, vencendo hoje, ou nos próximos 15 dias
    for (const t of transactions) {
      if (t.status === 'Pago') continue
      const dias = Math.floor(
        (new Date(t.dueDate + 'T00:00:00').getTime() - new Date(hoje + 'T00:00:00').getTime())
        / (1000 * 60 * 60 * 24)
      )
      if (dias > JANELA_PREGOES_DIAS) continue
      const vencimento = new Date(t.dueDate + 'T12:00:00')
      lista.push({
        key: `tx-${t.id}`,
        tipo: 'Financeiro',
        titulo: t.description,
        subtitulo: `${t.type === 'Pagar' ? 'A pagar' : 'A receber'} — ${t.category}${t.clientId ? ` — ${clientName(t.clientId)}` : ''}`,
        data: t.dueDate,
        dias,
        valor: t.value,
        // Leva pro mês do vencimento (senão o lançamento fica invisível,
        // já que a tela só mostra o mês atual por padrão) e destaca a
        // linha certa.
        link: `/contas?mes=${vencimento.getMonth()}&ano=${vencimento.getFullYear()}&highlight=${t.id}`,
      })
    }

    // Plataformas (assinaturas ativas) vencendo ou já vencidas — mesma
    // régua de calcDocStatus, mas com a antecedência de aviso vindo do
    // próprio registro (dias_aviso_vencimento), não de um valor fixo.
    for (const cp of clientPlatforms) {
      const status = calcPlatformStatus(cp.dataVencimento, cp.diasAvisoVencimento)
      if (status !== 'vencendo' && status !== 'vencida') continue
      lista.push({
        key: `platform-${cp.id}`,
        tipo: 'Plataforma',
        titulo: platforms.find((p) => p.id === cp.platformId)?.nome ?? 'Plataforma removida',
        subtitulo: clientName(cp.clientId),
        data: cp.dataVencimento ?? hoje,
        dias: diasParaVencer(cp.dataVencimento) ?? 0,
        valor: cp.tipo === 'paga' ? cp.valorMensalidade ?? undefined : undefined,
        link: `/cadastros?tab=plataformas&clientId=${cp.clientId}`,
      })
    }

    // Oportunidades (editais enviados pro cliente avaliar, antes de virar
    // licitação de verdade) urgentes ou vencidas — mesma régua de
    // calcOpportunityStatus/diasParaSessao usada na aba Oportunidades, com a
    // antecedência de aviso vindo do próprio registro (dias_aviso_prazo).
    for (const o of opportunities) {
      const status = calcOpportunityStatus(o)
      if (status !== 'urgente' && status !== 'vencida') continue
      lista.push({
        key: `opportunity-${o.id}`,
        tipo: 'Oportunidade',
        titulo: o.titulo,
        subtitulo: `${clientName(o.clientId)} — aguardando resposta`,
        data: o.dataSessao ?? hoje,
        dias: diasParaSessao(o.dataSessao) ?? 0,
        link: `/cadastros?tab=oportunidades`,
      })
    }

    // Empenhos com data de vencimento chegando ou já vencida — o prazo em
    // que a prefeitura deveria pagar. Vencimento é opcional no cadastro:
    // empenho sem data nunca aparece aqui (calcEmpenhoVencimentoStatus
    // devolve 'sem_vencimento'), em vez de virar um falso "vencido".
    // Cancelado, inativo e já Faturado (todas as parcelas de comissão
    // vinculadas já pagas em Transações — ver statusExibidoEmpenho) ficam
    // de fora: não há mais nada a cobrar desses.
    for (const e of empenhos) {
      if (!e.isActive || statusExibidoEmpenho(e, transactions) !== 'Pendente') continue
      const status = calcEmpenhoVencimentoStatus(e.dataVencimento)
      if (status !== 'vencendo' && status !== 'vencido') continue
      lista.push({
        key: `empenho-${e.id}`,
        tipo: 'Empenho',
        titulo: `Empenho nº ${e.numeroEmpenho ?? 'a definir'}`,
        subtitulo: `${clientName(e.clientId)} — ${e.status}`,
        data: e.dataVencimento ?? hoje,
        dias: diasParaVencerEmpenho(e.dataVencimento) ?? 0,
        valor: e.valorEmpenhada,
        link: '/contas?tab=empenhos',
      })
    }

    // Comissão de empenho que a prefeitura já liquidou (pagou o cliente) há
    // mais de LIMIAR_REPASSE_ATRASADO_DIAS dias, mas o cliente ainda não
    // repassou pra gente (lançamento continua não "Pago"). Diferente do
    // "Financeiro" acima, que olha o PRÓPRIO vencimento da comissão — aqui o
    // gatilho é a liquidação da prefeitura, que pode acontecer bem antes do
    // vencimento (prefeitura rápida, cliente lento) e merece cobrança
    // mesmo sem a comissão estar tecnicamente vencida ainda.
    for (const t of transactions) {
      if (!isRepasseAtrasado(t) || !t.dataLiquidacaoPrefeitura) continue
      const vencimento = new Date(t.dueDate + 'T12:00:00')
      lista.push({
        key: `repasse-${t.id}`,
        tipo: 'Repasse',
        titulo: t.description,
        subtitulo: `${clientName(t.clientId)} — prefeitura já liquidou`,
        data: t.dataLiquidacaoPrefeitura,
        dias: -(diasDesdeLiquidacaoPrefeitura(t) ?? 0),
        valor: t.value,
        link: `/contas?mes=${vencimento.getMonth()}&ano=${vencimento.getFullYear()}&highlight=${t.id}`,
      })
    }

    return lista.sort((a, b) => a.dias - b.dias)
  }, [biddings, documents, allChecklistItems, transactions, clients, clientPlatforms, platforms, opportunities, empenhos])

  const isLoading = loadingBiddings || loadingTransactions || loadingDocuments || loadingChecklist || loadingPlatforms || loadingOpportunities || loadingEmpenhos

  return { itens, isLoading }
}

// Tipos de prazo que viram "Central de Prazos — Documentação": processo e
// compliance, sem valor em dinheiro associado ao vencimento.
export const TIPOS_DOCUMENTACAO: ItemPrazo['tipo'][] = ['Pregão', 'Certidão', 'Plataforma', 'Oportunidade']

// Tipos de prazo que viram "Central de Prazos — Financeiro": tudo que
// envolve dinheiro a pagar, receber ou repassar.
export const TIPOS_FINANCEIRO: ItemPrazo['tipo'][] = ['Financeiro', 'Empenho', 'Repasse']
