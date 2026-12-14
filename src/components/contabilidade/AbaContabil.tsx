import { useMemo, useState } from 'react'
import { Printer, Pencil } from 'lucide-react'
import { Card } from '../ui/Primitives'
import { Select, Input, Button } from '../ui/FormControls'
import { formatBRL, contasInternasIds } from '../../hooks/useAccountBalances'
import { useTransactions } from '../../hooks/useTransactions'
import { useCategories } from '../../hooks/useCategories'
import { useGruposContabeis } from '../../hooks/useGruposContabeis'
import { useFinancialAccounts } from '../../hooks/useFinancialAccounts'
import { useAccountBalances } from '../../hooks/useAccountBalances'
import { useEmpresaPerfil } from '../../hooks/useEmpresaPerfil'
import { useSimplesNacional } from '../../hooks/useSimplesNacional'
import { todayLocalISO, dateToLocalISO } from '../../lib/dateUtils'
import type { GrupoContabil, Transaction } from '../../types/domain'

type LinhaCategoria = { nome: string; valor: number }
type GrupoDre = { grupo: GrupoContabil; total: number; categorias: LinhaCategoria[] }

const fmtParen = (valor: number, negativo: boolean) => (negativo ? `(${formatBRL(Math.abs(valor))})` : formatBRL(valor))
const fmtPct = (valor: number, base: number, negativo: boolean) => {
  if (base <= 0) return '—'
  const pct = (Math.abs(valor) / base) * 100
  return negativo ? `(${pct.toFixed(1)}%)` : `${pct.toFixed(1)}%`
}

export default function AbaContabil() {
  const { transactions } = useTransactions()
  const { allCategories } = useCategories()
  const { grupos } = useGruposContabeis()
  const { accounts } = useFinancialAccounts()
  const { patrimonioTotal } = useAccountBalances(accounts, transactions)
  // Lançamento vinculado a uma conta Caixa Interno (fictícia, controle
  // pessoal) não é resultado nem patrimônio da empresa — fica fora do DRE
  // e do Balanço, mesma regra já aplicada ao Patrimônio Total acima.
  const internalIds = useMemo(() => contasInternasIds(accounts), [accounts])
  const { perfil, salvarPerfil } = useEmpresaPerfil()
  const { conferenciaDas } = useSimplesNacional()

  const currentYear = new Date().getFullYear()
  const [dreYear, setDreYear] = useState(currentYear)
  const [comparar, setComparar] = useState(false)
  const [editandoPerfil, setEditandoPerfil] = useState(false)
  const [formPerfil, setFormPerfil] = useState({
    razaoSocial: perfil?.razaoSocial ?? '',
    cnpj: perfil?.cnpj ?? '',
    endereco: perfil?.endereco ?? '',
    capitalSocial: perfil?.capitalSocial ?? 0,
    representanteNome: perfil?.representanteNome ?? '',
    representanteCpf: perfil?.representanteCpf ?? '',
    representanteEstadoCivil: perfil?.representanteEstadoCivil ?? '',
    representanteEndereco: perfil?.representanteEndereco ?? '',
    bancoNome: perfil?.bancoNome ?? '',
    bancoAgencia: perfil?.bancoAgencia ?? '',
    bancoConta: perfil?.bancoConta ?? '',
    chavePix: perfil?.chavePix ?? '',
    comarcaForoPadrao: perfil?.comarcaForoPadrao ?? '',
  })

  const availableYears = useMemo(() => {
    const years = new Set(
      transactions.filter((t) => t.status === 'Pago' && t.paymentDate).map((t) => Number(t.paymentDate!.slice(0, 4)))
    )
    years.add(currentYear)
    return Array.from(years).sort((a, b) => b - a)
  }, [transactions, currentYear])

  // Monta o DRE de um conjunto de lançamentos JÁ PAGOS e filtrados (um ano,
  // um mês, ou qualquer período) agrupado pelos grupos contábeis da Fase 5
  // — só os grupos com entraDre=true entram na conta (Distribuição de
  // Lucros e Retirada de Sócio, por exemplo, ficam de fora: são
  // movimentação de patrimônio líquido, não resultado do exercício).
  // Extraído de `montarDreAno` pra servir também o Balancete Mensal (um
  // DRE por mês) sem duplicar a lógica de agrupamento.
  const montarDrePeriodo = (pagas: Transaction[]) => {
    const grupoIdPorCategoria = new Map(allCategories.map((c) => [`${c.type}::${c.name}`, c.grupoId]))
    // Mesmo fallback "Outras Despesas"/"Outras Receitas" que
    // useGruposContabeis.ts já aplica em segundo plano pra categoria nova
    // sem grupo — usado aqui também, direto na montagem da DRE, em vez de
    // só confiar naquele reagrupamento já ter rodado. Sem isso, uma
    // categoria criada e usada num lançamento ANTES do reagrupamento em
    // segundo plano persistir o grupo_id ficava de fora do total
    // operacional da DRE (o `continue` abaixo pulava o lançamento
    // inteiro), enquanto o Resultado Financeiro (juros/multa) do MESMO
    // lançamento já contava normalmente — um "meio-lançamento" na DRE.
    const grupoPadraoId = {
      Pagar: grupos.find((g) => g.type === 'Pagar' && g.nome === 'Outras Despesas')?.id,
      Receber: grupos.find((g) => g.type === 'Receber' && g.nome === 'Outras Receitas')?.id,
    }
    const totalPorChave = new Map<string, number>()
    for (const t of pagas) {
      const grupoId = grupoIdPorCategoria.get(`${t.type}::${t.category}`) ?? grupoPadraoId[t.type]
      if (!grupoId) continue
      const chave = `${grupoId}::${t.category}`
      // Juros e multa embutidos no "value" do lançamento vão pro Resultado
      // Financeiro (abaixo), não pro grupo operacional da categoria — senão
      // um DAS pago com multa infla "Despesas Tributárias" indevidamente.
      const valorOperacional = t.value - (t.juros ?? 0) - (t.multa ?? 0)
      totalPorChave.set(chave, (totalPorChave.get(chave) ?? 0) + valorOperacional)
    }
    const montarLado = (tipo: 'Receber' | 'Pagar'): GrupoDre[] =>
      grupos
        .filter((g) => g.type === tipo && g.entraDre)
        .sort((a, b) => a.ordem - b.ordem)
        .map((g) => {
          const categorias = Array.from(totalPorChave.entries())
            .filter(([chave]) => chave.startsWith(`${g.id}::`))
            .map(([chave, valor]) => ({ nome: chave.split('::')[1], valor }))
            .sort((a, b) => b.valor - a.valor)
          return { grupo: g, total: categorias.reduce((s, c) => s + c.valor, 0), categorias }
        })
        .filter((g) => g.categorias.length > 0)

    const receita = montarLado('Receber')
    const despesa = montarLado('Pagar')
    const receitaTotal = receita.reduce((s, g) => s + g.total, 0)
    const despesaTotal = despesa.reduce((s, g) => s + g.total, 0)
    const resultadoOperacional = receitaTotal - despesaTotal

    // Resultado Financeiro: juros/multa recebidos de clientes (ganho) menos
    // juros/multa pagos por atraso próprio (custo) — fora do resultado
    // operacional, mesmo critério já aplicado no RBT12/DAS.
    const receitasFinanceiras = pagas.filter((t) => t.type === 'Receber').reduce((s, t) => s + (t.juros ?? 0) + (t.multa ?? 0), 0)
    const despesasFinanceiras = pagas.filter((t) => t.type === 'Pagar').reduce((s, t) => s + (t.juros ?? 0) + (t.multa ?? 0), 0)
    const resultadoFinanceiro = receitasFinanceiras - despesasFinanceiras

    return {
      receita, despesa, receitaTotal, despesaTotal, resultadoOperacional,
      receitasFinanceiras, despesasFinanceiras, resultadoFinanceiro,
      resultado: resultadoOperacional + resultadoFinanceiro,
    }
  }

  const montarDreAno = (ano: number) =>
    montarDrePeriodo(transactions.filter((t) => t.status === 'Pago' && t.paymentDate?.startsWith(String(ano)) && !internalIds.has(t.accountId ?? '')))

  const pagasDoMes = (mesRef: string) =>
    transactions.filter((t) => t.status === 'Pago' && t.paymentDate?.slice(0, 7) === mesRef && !internalIds.has(t.accountId ?? ''))

  // Saldo de caixa e bancos "como se fosse hoje" em qualquer data passada —
  // réplica em função pura da fórmula de `useAccountBalances` (que não pode
  // ser chamada dentro de um loop, por causa das regras de hooks do React).
  // Só é reconstruível porque depende só de `paymentDate`, um fato
  // histórico fixo — diferente de Contas a Receber/Pagar em aberto, cujo
  // status atual não tem histórico (ver nota no Balancete Mensal abaixo).
  const patrimonioAte = (dataLimiteISO: string): number => {
    const toCents = (v: number) => Math.round(v * 100)
    let standardCents = 0
    let creditCents = 0
    for (const acc of accounts) {
      const pagasConta = transactions.filter((t) => t.accountId === acc.id && t.status === 'Pago' && t.paymentDate && t.paymentDate <= dataLimiteISO)
      if (acc.type === 'CARTAO_CREDITO') {
        const fatura = pagasConta.filter((t) => t.type === 'Pagar').reduce((s, t) => s + t.value, 0)
        creditCents += toCents(acc.startingBalance ?? 0) + toCents(fatura)
      } else {
        const receber = pagasConta.filter((t) => t.type === 'Receber').reduce((s, t) => s + t.value, 0)
        const pagar = pagasConta.filter((t) => t.type === 'Pagar').reduce((s, t) => s + t.value, 0)
        standardCents += toCents(acc.startingBalance ?? 0) + toCents(receber) - toCents(pagar)
      }
    }
    return (standardCents - creditCents) / 100
  }

  // Soma de Distribuição de Lucros / Retirada de Sócio num período — grupo
  // com entraDre=false, por isso fica de fora da DRE mas entra no DFC
  // (Atividades de Financiamento) e no DMPL (redução de Lucros Acumulados).
  const distribuicoesNoPeriodo = (pagas: Transaction[]): number => {
    const grupoDistribuicao = grupos.find((g) => g.type === 'Pagar' && g.nome === 'Distribuição de Lucros e Retiradas')
    if (!grupoDistribuicao) return 0
    const grupoIdPorCategoria = new Map(allCategories.map((c) => [`${c.type}::${c.name}`, c.grupoId]))
    return pagas.filter((t) => t.type === 'Pagar' && grupoIdPorCategoria.get(`${t.type}::${t.category}`) === grupoDistribuicao.id).reduce((s, t) => s + t.value, 0)
  }

  const dre = useMemo(
    () => montarDreAno(dreYear),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [transactions, allCategories, grupos, dreYear, internalIds]
  )
  const temDadosAnoAnterior = useMemo(
    () => transactions.some((t) => t.status === 'Pago' && t.paymentDate?.startsWith(String(dreYear - 1))),
    [transactions, dreYear]
  )
  const dreAnterior = useMemo(
    () => (comparar && temDadosAnoAnterior ? montarDreAno(dreYear - 1) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [comparar, temDadosAnoAnterior, transactions, allCategories, grupos, dreYear, internalIds]
  )

  // --- Balanço Patrimonial simplificado -------------------------------------
  const contasAReceber = transactions.filter((t) => t.type === 'Receber' && t.status !== 'Pago' && !internalIds.has(t.accountId ?? '')).reduce((s, t) => s + t.value, 0)
  const contasAPagar = transactions.filter((t) => t.type === 'Pagar' && t.status !== 'Pago' && !internalIds.has(t.accountId ?? '')).reduce((s, t) => s + t.value, 0)
  const competenciaAtual = todayLocalISO().slice(0, 7)
  const impostosARecolher = conferenciaDas(competenciaAtual)?.dasEstimado ?? 0

  const ativoTotal = patrimonioTotal + contasAReceber
  const passivoTotal = contasAPagar + impostosARecolher
  const capitalSocial = perfil?.capitalSocial ?? 0
  const lucrosAcumulados = ativoTotal - passivoTotal - capitalSocial

  // --- Balancete Mensal, DFC e DMPL ------------------------------------------
  const [abaDemonstracao, setAbaDemonstracao] = useState<'balancete' | 'dfc' | 'dmpl'>('balancete')

  // Balancete Mensal: um DRE por mês do ano selecionado, mais o saldo de
  // caixa e bancos no fim de cada mês. Contas a Receber/Pagar em aberto
  // FICAM DE FORA aqui de propósito — o campo `status` da transação não tem
  // histórico, então "em aberto em 31/mar" não é reconstruível; só "hoje"
  // (no card de Balanço Patrimonial acima) é um dado real.
  const balanceteMensal = useMemo(() => {
    const meses: Array<ReturnType<typeof montarDrePeriodo> & { mes: string; caixaFimMes: number }> = []
    for (let m = 0; m < 12; m++) {
      const mesRef = `${dreYear}-${String(m + 1).padStart(2, '0')}`
      const fimMes = new Date(dreYear, m + 1, 0)
      const fimMesISO = dateToLocalISO(fimMes)
      if (fimMesISO > todayLocalISO()) break
      meses.push({ mes: mesRef, ...montarDrePeriodo(pagasDoMes(mesRef)), caixaFimMes: patrimonioAte(fimMesISO) })
    }
    return meses
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transactions, allCategories, grupos, accounts, dreYear, internalIds])

  // DFC (método direto): Atividades Operacionais reaproveita os mesmos
  // totais da DRE do ano (recebimentos/pagamentos de clientes e
  // fornecedores, juros/multa); Atividades de Financiamento é a
  // distribuição de lucros/retirada de sócio (fora da DRE, mas é saída de
  // caixa real). Saldo inicial/final vêm de `patrimonioAte` — uma conferência
  // independente: deve bater com `dre.resultado - distribuicoesAno` se todo
  // lançamento estiver corretamente categorizado num grupo.
  const dfc = useMemo(() => {
    const distribuicoesAno = distribuicoesNoPeriodo(transactions.filter((t) => t.status === 'Pago' && t.paymentDate?.startsWith(String(dreYear)) && !internalIds.has(t.accountId ?? '')))
    const atividadesFinanciamento = -distribuicoesAno
    const saldoInicial = patrimonioAte(dateToLocalISO(new Date(dreYear - 1, 11, 31)))
    const saldoFinalData = dreYear === currentYear ? todayLocalISO() : dateToLocalISO(new Date(dreYear, 11, 31))
    const saldoFinal = patrimonioAte(saldoFinalData)
    return {
      recebimentosClientes: dre.receitaTotal,
      jurosMultaRecebidos: dre.receitasFinanceiras,
      pagamentosFornecedores: dre.despesaTotal,
      jurosMultaPagos: dre.despesasFinanceiras,
      atividadesOperacionais: dre.resultado,
      distribuicoesAno,
      atividadesFinanciamento,
      variacaoCaixa: dre.resultado + atividadesFinanciamento,
      saldoInicial,
      saldoFinal,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transactions, allCategories, grupos, accounts, dreYear, internalIds, dre, currentYear])

  // DMPL: Capital Social é estático (sem histórico). Lucros Acumulados do
  // ano CORRENTE é ancorado no mesmo número do Balanço acima (pra não
  // mostrar dois "Lucros Acumulados" divergentes nas duas telas); o saldo
  // em 1º de janeiro é obtido de trás pra frente a partir dali. Pra um ano
  // PASSADO, não há como reconstruir o residual do Balanço pra uma data
  // passada (Contas a Receber/Pagar em aberto não tem histórico), então
  // usa-se um acumulado por regime de caixa puro — aproximado, não bate
  // necessariamente com o residual do Balanço daquele momento.
  const dmpl = useMemo(() => {
    const isAnoCorrente = dreYear === currentYear
    const saldoFinal = isAnoCorrente
      ? lucrosAcumulados
      : (() => {
          const pagasAteFimAno = transactions.filter((t) => t.status === 'Pago' && t.paymentDate && t.paymentDate <= dateToLocalISO(new Date(dreYear, 11, 31)) && !internalIds.has(t.accountId ?? ''))
          return montarDrePeriodo(pagasAteFimAno).resultado - distribuicoesNoPeriodo(pagasAteFimAno)
        })()
    const distribuicoesAno = distribuicoesNoPeriodo(transactions.filter((t) => t.status === 'Pago' && t.paymentDate?.startsWith(String(dreYear)) && !internalIds.has(t.accountId ?? '')))
    const saldoInicial = saldoFinal - dre.resultado + distribuicoesAno
    return {
      capitalSocial,
      saldoInicial,
      resultadoExercicio: dre.resultado,
      distribuicoesAno,
      saldoFinal,
      isAproximado: !isAnoCorrente,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transactions, allCategories, grupos, accounts, dreYear, internalIds, dre, capitalSocial, lucrosAcumulados, currentYear])

  const salvarFormPerfil = () => {
    salvarPerfil.mutate(formPerfil, { onSuccess: () => setEditandoPerfil(false) })
  }

  return (
    <div className="px-6 mt-4 pb-10">
      <Card className="p-4 mb-4 screen-only">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-base-100">Demonstração do Resultado do Exercício</h3>
            <p className="text-[12px] text-base-500">Regime de caixa · agrupado pelo plano de contas</p>
          </div>
          <div className="flex items-center gap-2">
            {temDadosAnoAnterior && (
              <label className="flex items-center gap-1.5 text-[11.5px] text-base-400">
                <input type="checkbox" checked={comparar} onChange={(e) => setComparar(e.target.checked)} className="accent-accent-500" />
                Comparar com exercício anterior
              </label>
            )}
            <Select value={dreYear} onChange={(e) => setDreYear(parseInt(e.target.value))} className="w-32 !py-1.5 text-[12px]">
              {availableYears.map((y) => <option key={y} value={y}>{y}</option>)}
            </Select>
            <button
              onClick={() => window.print()}
              className="flex items-center gap-1.5 text-[11px] font-semibold text-base-950 bg-accent-500 hover:bg-accent-400 rounded-lg px-3 py-1.5 transition"
            >
              <Printer className="w-3.5 h-3.5" /> Imprimir / Exportar PDF
            </button>
          </div>
        </div>
      </Card>

      {(!perfil?.razaoSocial || editandoPerfil) && (
        <Card className="p-4 mb-4 screen-only">
          <h3 className="text-sm font-bold text-base-100 mb-1">Dados da Empresa</h3>
          <p className="text-[12px] text-base-500 mb-3">Aparecem no cabeçalho do DRE — preencha uma vez.</p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Input placeholder="Razão Social" value={formPerfil.razaoSocial} onChange={(e) => setFormPerfil({ ...formPerfil, razaoSocial: e.target.value })} />
            <Input placeholder="CNPJ" value={formPerfil.cnpj} onChange={(e) => setFormPerfil({ ...formPerfil, cnpj: e.target.value })} />
            <Input placeholder="Endereço" value={formPerfil.endereco} onChange={(e) => setFormPerfil({ ...formPerfil, endereco: e.target.value })} />
            <Input
              type="number" step="0.01" placeholder="Capital Social (R$)"
              value={formPerfil.capitalSocial || ''}
              onChange={(e) => setFormPerfil({ ...formPerfil, capitalSocial: parseFloat(e.target.value) || 0 })}
            />
          </div>

          <div className="border-t border-base-800 mt-4 pt-3">
            <p className="text-[12px] font-bold text-base-300 mb-1">Dados da Contratada (Módulo de Contratos)</p>
            <p className="text-[11px] text-base-500 mb-3">Preenchidos aqui uma vez só — usados automaticamente em todo contrato gerado, em vez de digitados de novo a cada um.</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
              <Input placeholder="Nome do Representante" value={formPerfil.representanteNome} onChange={(e) => setFormPerfil({ ...formPerfil, representanteNome: e.target.value })} />
              <Input placeholder="CPF do Representante" value={formPerfil.representanteCpf} onChange={(e) => setFormPerfil({ ...formPerfil, representanteCpf: e.target.value })} />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
              <Input placeholder="Endereço Residencial do Representante" value={formPerfil.representanteEndereco} onChange={(e) => setFormPerfil({ ...formPerfil, representanteEndereco: e.target.value })} />
              <Select value={formPerfil.representanteEstadoCivil} onChange={(e) => setFormPerfil({ ...formPerfil, representanteEstadoCivil: e.target.value })}>
                <option value="">Estado Civil — não informado</option>
                <option value="Solteiro(a)">Solteiro(a)</option>
                <option value="Casado(a)">Casado(a)</option>
                <option value="Divorciado(a)">Divorciado(a)</option>
                <option value="Viúvo(a)">Viúvo(a)</option>
                <option value="União Estável">União Estável</option>
              </Select>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-3">
              <Input placeholder="Banco (ex: 756 - Sicoob)" value={formPerfil.bancoNome} onChange={(e) => setFormPerfil({ ...formPerfil, bancoNome: e.target.value })} />
              <Input placeholder="Agência" value={formPerfil.bancoAgencia} onChange={(e) => setFormPerfil({ ...formPerfil, bancoAgencia: e.target.value })} />
              <Input placeholder="Conta" value={formPerfil.bancoConta} onChange={(e) => setFormPerfil({ ...formPerfil, bancoConta: e.target.value })} />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Input placeholder="Chave Pix" value={formPerfil.chavePix} onChange={(e) => setFormPerfil({ ...formPerfil, chavePix: e.target.value })} />
              <Input placeholder="Comarca do Foro Padrão (ex: Vacaria/RS)" value={formPerfil.comarcaForoPadrao} onChange={(e) => setFormPerfil({ ...formPerfil, comarcaForoPadrao: e.target.value })} />
            </div>
          </div>

          <div className="flex justify-end gap-2 mt-3">
            {perfil?.razaoSocial && <Button variant="secondary" onClick={() => setEditandoPerfil(false)}>Cancelar</Button>}
            <Button onClick={salvarFormPerfil} disabled={salvarPerfil.isPending}>{salvarPerfil.isPending ? 'Salvando...' : 'Salvar'}</Button>
          </div>
        </Card>
      )}

      {/* Demonstração profissional — visível na tela E usada como conteúdo
          de impressão (.print-only sem display:none inline, ao contrário
          do padrão antigo, porque agora a própria tela já tem a cara de
          documento formal, então não precisamos de duas versões). */}
      <div className="max-w-3xl mx-auto">
        <div className="print-only font-serif bg-white text-[#1c1c1a] rounded-sm shadow-lg border-t-4 border-accent-500 px-10 py-12">
          <div className="text-center mb-1 relative">
            {perfil?.razaoSocial && (
              <button onClick={() => setEditandoPerfil(true)} className="screen-only absolute right-0 top-0 p-1 text-slate-300 hover:text-accent-500">
                <Pencil className="w-3.5 h-3.5" />
              </button>
            )}
            <p className="text-lg font-bold tracking-wide">{perfil?.razaoSocial || 'Complete os dados da empresa acima'}</p>
            <p className="text-[11.5px] text-slate-500 font-sans mt-0.5">
              {perfil?.cnpj ? `CNPJ ${perfil.cnpj}` : ''}{perfil?.cnpj && perfil?.endereco ? ' · ' : ''}{perfil?.endereco ?? ''}
            </p>
          </div>

          <div className="text-center my-6 py-3 border-t border-b border-slate-300">
            <p className="text-[13px] font-bold uppercase tracking-[0.09em]">Demonstração do Resultado do Exercício</p>
            <p className="text-[11px] text-slate-500 font-sans mt-1">
              Exercício findo em 31 de dezembro de {dreYear} · Valores expressos em Reais (R$)
            </p>
          </div>

          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b-2 border-[#1c1c1a]">
                <th className="text-left font-sans text-[9.5px] uppercase tracking-wider text-slate-500 font-bold pb-2">Descrição</th>
                <th className="text-right font-sans text-[9.5px] uppercase tracking-wider text-slate-500 font-bold pb-2">{dreYear}</th>
                <th className="text-right font-sans text-[9.5px] uppercase tracking-wider text-slate-500 font-bold pb-2 w-14">AV%</th>
                {dreAnterior && <th className="text-right font-sans text-[9.5px] uppercase tracking-wider text-slate-500 font-bold pb-2">{dreYear - 1}</th>}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="pt-4 font-bold uppercase text-[11.5px] tracking-wide" colSpan={dreAnterior ? 4 : 3}>Receita Operacional Bruta</td>
              </tr>
              {dre.receita.flatMap((g) => g.categorias.map((c) => (
                <tr key={`${g.grupo.id}-${c.nome}`}>
                  <td className="py-1 pl-5 text-slate-600 text-[12.5px]">{c.nome}</td>
                  <td className="py-1 text-right tabular-nums">{formatBRL(c.valor)}</td>
                  <td className="py-1 text-right tabular-nums text-[11.5px] text-slate-500">{fmtPct(c.valor, dre.receitaTotal, false)}</td>
                  {dreAnterior && <td className="py-1 text-right tabular-nums text-slate-500">{formatBRL(dreAnterior.receita.flatMap((gg) => gg.categorias).find((cc) => cc.nome === c.nome)?.valor ?? 0)}</td>}
                </tr>
              )))}

              <tr className="border-t border-slate-300">
                <td className="py-2 font-bold text-[12.5px]">Receita Operacional Líquida</td>
                <td className="py-2 text-right tabular-nums font-bold">{formatBRL(dre.receitaTotal)}</td>
                <td className="py-2 text-right tabular-nums font-bold text-[11.5px]">100,0%</td>
                {dreAnterior && <td className="py-2 text-right tabular-nums font-bold">{formatBRL(dreAnterior.receitaTotal)}</td>}
              </tr>

              <tr>
                <td className="pt-5 font-bold uppercase text-[11.5px] tracking-wide" colSpan={dreAnterior ? 4 : 3}>(–) Despesas Operacionais</td>
              </tr>
              {dre.despesa.flatMap((g) => g.categorias.map((c) => (
                <tr key={`${g.grupo.id}-${c.nome}`}>
                  <td className="py-1 pl-5 text-slate-600 text-[12.5px]">{c.nome}</td>
                  <td className="py-1 text-right tabular-nums text-[#7a2d2d]">{fmtParen(c.valor, true)}</td>
                  <td className="py-1 text-right tabular-nums text-[11.5px] text-slate-500">{fmtPct(c.valor, dre.receitaTotal, true)}</td>
                  {dreAnterior && <td className="py-1 text-right tabular-nums text-slate-500">{fmtParen(dreAnterior.despesa.flatMap((gg) => gg.categorias).find((cc) => cc.nome === c.nome)?.valor ?? 0, true)}</td>}
                </tr>
              )))}

              <tr className="border-t border-slate-300">
                <td className="py-2 font-bold text-[12.5px]">Total das Despesas Operacionais</td>
                <td className="py-2 text-right tabular-nums font-bold text-[#7a2d2d]">{fmtParen(dre.despesaTotal, true)}</td>
                <td className="py-2 text-right tabular-nums font-bold text-[11.5px]">{fmtPct(dre.despesaTotal, dre.receitaTotal, true)}</td>
                {dreAnterior && <td className="py-2 text-right tabular-nums font-bold">{fmtParen(dreAnterior.despesaTotal, true)}</td>}
              </tr>

              <tr className="border-t border-slate-300">
                <td className="py-2 font-bold text-[12.5px]">Resultado Operacional</td>
                <td className="py-2 text-right tabular-nums font-bold">{formatBRL(dre.resultadoOperacional)}</td>
                <td className="py-2 text-right tabular-nums font-bold text-[11.5px]">{fmtPct(dre.resultadoOperacional, dre.receitaTotal, false)}</td>
                {dreAnterior && <td className="py-2 text-right tabular-nums font-bold">{formatBRL(dreAnterior.resultadoOperacional)}</td>}
              </tr>

              {(dre.receitasFinanceiras !== 0 || dre.despesasFinanceiras !== 0) && (
                <>
                  <tr>
                    <td className="pt-5 font-bold uppercase text-[11.5px] tracking-wide" colSpan={dreAnterior ? 4 : 3}>Resultado Financeiro</td>
                  </tr>
                  <tr>
                    <td className="py-1 pl-5 text-slate-600 text-[12.5px]">Juros e Multas Recebidos</td>
                    <td className="py-1 text-right tabular-nums">{formatBRL(dre.receitasFinanceiras)}</td>
                    <td className="py-1 text-right tabular-nums text-[11.5px] text-slate-500">{fmtPct(dre.receitasFinanceiras, dre.receitaTotal, false)}</td>
                    {dreAnterior && <td className="py-1 text-right tabular-nums text-slate-500">{formatBRL(dreAnterior.receitasFinanceiras)}</td>}
                  </tr>
                  <tr>
                    <td className="py-1 pl-5 text-slate-600 text-[12.5px]">Juros e Multas Pagos</td>
                    <td className="py-1 text-right tabular-nums text-[#7a2d2d]">{fmtParen(dre.despesasFinanceiras, true)}</td>
                    <td className="py-1 text-right tabular-nums text-[11.5px] text-slate-500">{fmtPct(dre.despesasFinanceiras, dre.receitaTotal, true)}</td>
                    {dreAnterior && <td className="py-1 text-right tabular-nums text-slate-500">{fmtParen(dreAnterior.despesasFinanceiras, true)}</td>}
                  </tr>
                  <tr className="border-t border-slate-300">
                    <td className="py-2 font-bold text-[12.5px]">Total do Resultado Financeiro</td>
                    <td className="py-2 text-right tabular-nums font-bold">{formatBRL(dre.resultadoFinanceiro)}</td>
                    <td className="py-2 text-right tabular-nums font-bold text-[11.5px]">{fmtPct(dre.resultadoFinanceiro, dre.receitaTotal, false)}</td>
                    {dreAnterior && <td className="py-2 text-right tabular-nums font-bold">{formatBRL(dreAnterior.resultadoFinanceiro)}</td>}
                  </tr>
                </>
              )}

              <tr className="border-t-2 border-[#1c1c1a]" style={{ borderBottom: '4px double #1c1c1a' }}>
                <td className="py-3 font-bold uppercase tracking-wide text-[14px]">Resultado Líquido do Exercício</td>
                <td className="py-3 text-right tabular-nums font-bold text-[15px] text-accent-500">{formatBRL(dre.resultado)}</td>
                <td className="py-3 text-right tabular-nums font-bold text-[12px]">{fmtPct(dre.resultado, dre.receitaTotal, false)}</td>
                {dreAnterior && <td className="py-3 text-right tabular-nums font-bold text-[15px]">{formatBRL(dreAnterior.resultado)}</td>}
              </tr>
            </tbody>
          </table>

          <div className="flex justify-end gap-8 mt-6 font-sans">
            <div className="text-right">
              <p className="text-[9.5px] uppercase tracking-wider text-slate-500 font-bold">Margem Líquida</p>
              <p className="text-[15px] font-bold text-accent-500 tabular-nums">{fmtPct(dre.resultado, dre.receitaTotal, false)}</p>
            </div>
          </div>

          <div className="flex justify-between items-end mt-10 font-sans">
            <div className="border-t border-[#1c1c1a] w-56 pt-1.5 text-[11px]">Sócio-Administrador</div>
            <p className="text-[11px] text-slate-500">Gerado em {new Date().toLocaleDateString('pt-BR')}</p>
          </div>

          <p className="text-[10px] text-slate-500 mt-8 pt-3 border-t border-slate-300 font-sans leading-relaxed">
            Demonstrativo gerado para fins gerenciais e de conferência interna, com base nos lançamentos registrados no sistema.
            A apuração fiscal oficial (DAS, PGDAS-D e demais obrigações acessórias) permanece sob responsabilidade da contabilidade externa.
            Documento gerado automaticamente pelo sistema ConectaGov.
          </p>
        </div>
      </div>

      {/* --- Balanço Patrimonial ------------------------------------------- */}
      <Card className="p-5 mt-4 max-w-3xl mx-auto screen-only">
        <h3 className="text-sm font-bold text-base-100 mb-1">Balanço Patrimonial</h3>
        <p className="text-[12px] text-base-500 mb-4">
          Simplificado — alimentado pelas mesmas contas bancárias e lançamentos já usados no resto do sistema, mais o DAS estimado do mês vigente.
        </p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <h4 className="text-[10.5px] uppercase tracking-wider text-base-500 font-bold border-b border-base-800 pb-1.5 mb-2">Ativo</h4>
            <div className="flex justify-between text-[13px] py-1"><span className="text-base-400">Caixa e Bancos</span><span className="font-mono text-base-200">{formatBRL(patrimonioTotal)}</span></div>
            <div className="flex justify-between text-[13px] py-1"><span className="text-base-400">Contas a Receber</span><span className="font-mono text-base-200">{formatBRL(contasAReceber)}</span></div>
            <div className="flex justify-between text-[13px] py-2 mt-1 border-t border-base-800 font-bold"><span className="text-base-200">Total do Ativo</span><span className="font-mono text-base-100">{formatBRL(ativoTotal)}</span></div>
          </div>
          <div>
            <h4 className="text-[10.5px] uppercase tracking-wider text-base-500 font-bold border-b border-base-800 pb-1.5 mb-2">Passivo + Patrimônio Líquido</h4>
            <div className="flex justify-between text-[13px] py-1"><span className="text-base-400">Contas a Pagar</span><span className="font-mono text-base-200">{formatBRL(contasAPagar)}</span></div>
            <div className="flex justify-between text-[13px] py-1"><span className="text-base-400">Impostos a Recolher (DAS do mês)</span><span className="font-mono text-base-200">{formatBRL(impostosARecolher)}</span></div>
            <div className="flex justify-between text-[13px] py-1"><span className="text-base-400">Capital Social</span><span className="font-mono text-base-200">{formatBRL(capitalSocial)}</span></div>
            <div className="flex justify-between text-[13px] py-1"><span className="text-base-400">Lucros Acumulados <span className="text-[10px] text-base-500">(calculado)</span></span><span className="font-mono text-base-200">{formatBRL(lucrosAcumulados)}</span></div>
            <div className="flex justify-between text-[13px] py-2 mt-1 border-t border-base-800 font-bold"><span className="text-base-200">Total</span><span className="font-mono text-base-100">{formatBRL(passivoTotal + capitalSocial + lucrosAcumulados)}</span></div>
          </div>
        </div>
        {!perfil?.capitalSocial && (
          <p className="text-[11px] text-warning-400 mt-3">
            Capital Social não preenchido — complete nos "Dados da Empresa" acima pro Balanço refletir o valor real do contrato social.
          </p>
        )}
      </Card>

      {/* --- Balancete Mensal / DFC / DMPL ----------------------------------- */}
      <Card className="p-4 mt-4 mb-4 max-w-3xl mx-auto screen-only">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 bg-base-900 rounded-lg p-1">
            {([
              { key: 'balancete', label: 'Balancete Mensal' },
              { key: 'dfc', label: 'Fluxo de Caixa (DFC)' },
              { key: 'dmpl', label: 'Mutações do PL (DMPL)' },
            ] as const).map((aba) => (
              <button
                key={aba.key}
                onClick={() => setAbaDemonstracao(aba.key)}
                className={`text-[11.5px] font-semibold px-3 py-1.5 rounded-md transition ${
                  abaDemonstracao === aba.key ? 'bg-accent-500 text-base-950' : 'text-base-400 hover:text-base-200'
                }`}
              >
                {aba.label}
              </button>
            ))}
          </div>
          <button
            onClick={() => window.print()}
            className="flex items-center gap-1.5 text-[11px] font-semibold text-base-950 bg-accent-500 hover:bg-accent-400 rounded-lg px-3 py-1.5 transition"
          >
            <Printer className="w-3.5 h-3.5" /> Imprimir / Exportar PDF
          </button>
        </div>
      </Card>

      {/* Só a aba ativa é montada no DOM — .print-only marca tudo que é
          visível na impressão, então se as três ficassem sempre montadas
          a impressão mostraria as três empilhadas, não só a selecionada. */}
      {abaDemonstracao === 'balancete' && (
        <div className="max-w-3xl mx-auto">
          <div className="print-only font-serif bg-white text-[#1c1c1a] rounded-sm shadow-lg border-t-4 border-accent-500 px-10 py-12">
            <div className="text-center mb-1">
              <p className="text-lg font-bold tracking-wide">{perfil?.razaoSocial || 'Complete os dados da empresa acima'}</p>
              <p className="text-[11.5px] text-slate-500 font-sans mt-0.5">
                {perfil?.cnpj ? `CNPJ ${perfil.cnpj}` : ''}{perfil?.cnpj && perfil?.endereco ? ' · ' : ''}{perfil?.endereco ?? ''}
              </p>
            </div>
            <div className="text-center my-6 py-3 border-t border-b border-slate-300">
              <p className="text-[13px] font-bold uppercase tracking-[0.09em]">Balancete Mensal</p>
              <p className="text-[11px] text-slate-500 font-sans mt-1">Exercício de {dreYear} · Regime de caixa · Valores expressos em Reais (R$)</p>
            </div>
            <table className="w-full text-[12px]">
              <thead>
                <tr className="border-b-2 border-[#1c1c1a]">
                  <th className="text-left font-sans text-[9px] uppercase tracking-wider text-slate-500 font-bold pb-2">Mês</th>
                  <th className="text-right font-sans text-[9px] uppercase tracking-wider text-slate-500 font-bold pb-2">Receita</th>
                  <th className="text-right font-sans text-[9px] uppercase tracking-wider text-slate-500 font-bold pb-2">Despesa</th>
                  <th className="text-right font-sans text-[9px] uppercase tracking-wider text-slate-500 font-bold pb-2">Resultado</th>
                  <th className="text-right font-sans text-[9px] uppercase tracking-wider text-slate-500 font-bold pb-2">Caixa (fim do mês)</th>
                </tr>
              </thead>
              <tbody>
                {balanceteMensal.map((m) => (
                  <tr key={m.mes} className="border-b border-slate-200">
                    <td className="py-1.5 text-slate-700">{new Date(`${m.mes}-01T12:00:00`).toLocaleDateString('pt-BR', { month: 'long', year: '2-digit' })}</td>
                    <td className="py-1.5 text-right tabular-nums">{formatBRL(m.receitaTotal)}</td>
                    <td className="py-1.5 text-right tabular-nums text-[#7a2d2d]">{fmtParen(m.despesaTotal, true)}</td>
                    <td className="py-1.5 text-right tabular-nums font-bold">{formatBRL(m.resultado)}</td>
                    <td className="py-1.5 text-right tabular-nums text-slate-600">{formatBRL(m.caixaFimMes)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-[#1c1c1a]">
                  <td className="py-2 font-bold">Total do Exercício</td>
                  <td className="py-2 text-right tabular-nums font-bold">{formatBRL(balanceteMensal.reduce((s, m) => s + m.receitaTotal, 0))}</td>
                  <td className="py-2 text-right tabular-nums font-bold text-[#7a2d2d]">{fmtParen(balanceteMensal.reduce((s, m) => s + m.despesaTotal, 0), true)}</td>
                  <td className="py-2 text-right tabular-nums font-bold text-accent-500">{formatBRL(balanceteMensal.reduce((s, m) => s + m.resultado, 0))}</td>
                  <td></td>
                </tr>
              </tfoot>
            </table>
            <p className="text-[10px] text-slate-500 mt-8 pt-3 border-t border-slate-300 font-sans leading-relaxed">
              Contas a Receber e a Pagar em aberto não são apresentadas por mês neste balancete — o sistema registra apenas a situação atual desses saldos, sem histórico por competência.
              Demonstrativo gerado para fins gerenciais, com base nos lançamentos registrados no sistema.
            </p>
          </div>
        </div>
      )}

      {abaDemonstracao === 'dfc' && (
        <div className="max-w-3xl mx-auto">
          <div className="print-only font-serif bg-white text-[#1c1c1a] rounded-sm shadow-lg border-t-4 border-accent-500 px-10 py-12">
            <div className="text-center mb-1">
              <p className="text-lg font-bold tracking-wide">{perfil?.razaoSocial || 'Complete os dados da empresa acima'}</p>
              <p className="text-[11.5px] text-slate-500 font-sans mt-0.5">
                {perfil?.cnpj ? `CNPJ ${perfil.cnpj}` : ''}{perfil?.cnpj && perfil?.endereco ? ' · ' : ''}{perfil?.endereco ?? ''}
              </p>
            </div>
            <div className="text-center my-6 py-3 border-t border-b border-slate-300">
              <p className="text-[13px] font-bold uppercase tracking-[0.09em]">Demonstração de Fluxo de Caixa</p>
              <p className="text-[11px] text-slate-500 font-sans mt-1">Método direto · Exercício findo em 31 de dezembro de {dreYear} · Valores expressos em Reais (R$)</p>
            </div>
            <table className="w-full text-[13px]">
              <tbody>
                <tr><td className="pt-2 font-bold uppercase text-[11.5px] tracking-wide" colSpan={2}>Atividades Operacionais</td></tr>
                <tr><td className="py-1 pl-5 text-slate-600 text-[12.5px]">Recebimentos de Clientes</td><td className="py-1 text-right tabular-nums">{formatBRL(dfc.recebimentosClientes)}</td></tr>
                <tr><td className="py-1 pl-5 text-slate-600 text-[12.5px]">Juros e Multas Recebidos</td><td className="py-1 text-right tabular-nums">{formatBRL(dfc.jurosMultaRecebidos)}</td></tr>
                <tr><td className="py-1 pl-5 text-slate-600 text-[12.5px]">Pagamentos a Fornecedores e Despesas</td><td className="py-1 text-right tabular-nums text-[#7a2d2d]">{fmtParen(dfc.pagamentosFornecedores, true)}</td></tr>
                <tr><td className="py-1 pl-5 text-slate-600 text-[12.5px]">Juros e Multas Pagos</td><td className="py-1 text-right tabular-nums text-[#7a2d2d]">{fmtParen(dfc.jurosMultaPagos, true)}</td></tr>
                <tr className="border-t border-slate-300">
                  <td className="py-2 font-bold text-[12.5px]">Caixa Líquido Gerado pelas Atividades Operacionais</td>
                  <td className="py-2 text-right tabular-nums font-bold">{formatBRL(dfc.atividadesOperacionais)}</td>
                </tr>

                <tr><td className="pt-5 font-bold uppercase text-[11.5px] tracking-wide" colSpan={2}>Atividades de Financiamento</td></tr>
                <tr><td className="py-1 pl-5 text-slate-600 text-[12.5px]">Distribuição de Lucros / Retirada de Sócio</td><td className="py-1 text-right tabular-nums text-[#7a2d2d]">{fmtParen(dfc.distribuicoesAno, true)}</td></tr>
                <tr className="border-t border-slate-300">
                  <td className="py-2 font-bold text-[12.5px]">Caixa Líquido Usado nas Atividades de Financiamento</td>
                  <td className="py-2 text-right tabular-nums font-bold">{formatBRL(dfc.atividadesFinanciamento)}</td>
                </tr>

                <tr className="border-t-2 border-[#1c1c1a]">
                  <td className="py-3 font-bold uppercase tracking-wide text-[13px]">Variação Líquida de Caixa no Período</td>
                  <td className="py-3 text-right tabular-nums font-bold text-[14px] text-accent-500">{formatBRL(dfc.variacaoCaixa)}</td>
                </tr>
                <tr><td className="pt-5 pl-0 text-slate-600 text-[12.5px]">Saldo de Caixa e Bancos no Início do Período</td><td className="pt-5 text-right tabular-nums">{formatBRL(dfc.saldoInicial)}</td></tr>
                <tr><td className="py-1 text-slate-600 text-[12.5px]">Saldo de Caixa e Bancos no Fim do Período</td><td className="py-1 text-right tabular-nums font-bold">{formatBRL(dfc.saldoFinal)}</td></tr>
              </tbody>
            </table>
            <p className="text-[10px] text-slate-500 mt-8 pt-3 border-t border-slate-300 font-sans leading-relaxed">
              Demonstrativo gerado para fins gerenciais, com base nos lançamentos registrados no sistema. O saldo de caixa inicial e final é apurado de forma independente, a partir do histórico de pagamentos das contas bancárias.
            </p>
          </div>
        </div>
      )}

      {abaDemonstracao === 'dmpl' && (
        <div className="max-w-3xl mx-auto">
          <div className="print-only font-serif bg-white text-[#1c1c1a] rounded-sm shadow-lg border-t-4 border-accent-500 px-10 py-12">
            <div className="text-center mb-1">
              <p className="text-lg font-bold tracking-wide">{perfil?.razaoSocial || 'Complete os dados da empresa acima'}</p>
              <p className="text-[11.5px] text-slate-500 font-sans mt-0.5">
                {perfil?.cnpj ? `CNPJ ${perfil.cnpj}` : ''}{perfil?.cnpj && perfil?.endereco ? ' · ' : ''}{perfil?.endereco ?? ''}
              </p>
            </div>
            <div className="text-center my-6 py-3 border-t border-b border-slate-300">
              <p className="text-[13px] font-bold uppercase tracking-[0.09em]">Demonstração das Mutações do Patrimônio Líquido</p>
              <p className="text-[11px] text-slate-500 font-sans mt-1">Exercício findo em 31 de dezembro de {dreYear} · Valores expressos em Reais (R$)</p>
            </div>
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b-2 border-[#1c1c1a]">
                  <th className="text-left font-sans text-[9.5px] uppercase tracking-wider text-slate-500 font-bold pb-2">Descrição</th>
                  <th className="text-right font-sans text-[9.5px] uppercase tracking-wider text-slate-500 font-bold pb-2">Capital Social</th>
                  <th className="text-right font-sans text-[9.5px] uppercase tracking-wider text-slate-500 font-bold pb-2">Lucros Acumulados</th>
                  <th className="text-right font-sans text-[9.5px] uppercase tracking-wider text-slate-500 font-bold pb-2">Total</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="py-1.5 text-slate-700">Saldo em 1º de janeiro de {dreYear}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatBRL(dmpl.capitalSocial)}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatBRL(dmpl.saldoInicial)}</td>
                  <td className="py-1.5 text-right tabular-nums font-bold">{formatBRL(dmpl.capitalSocial + dmpl.saldoInicial)}</td>
                </tr>
                <tr>
                  <td className="py-1.5 text-slate-700">Resultado do Exercício</td>
                  <td className="py-1.5 text-right tabular-nums text-slate-400">—</td>
                  <td className="py-1.5 text-right tabular-nums">{formatBRL(dmpl.resultadoExercicio)}</td>
                  <td className="py-1.5 text-right tabular-nums font-bold">{formatBRL(dmpl.resultadoExercicio)}</td>
                </tr>
                <tr className="border-b border-slate-200">
                  <td className="py-1.5 text-slate-700">Distribuição de Lucros / Retirada de Sócio</td>
                  <td className="py-1.5 text-right tabular-nums text-slate-400">—</td>
                  <td className="py-1.5 text-right tabular-nums text-[#7a2d2d]">{fmtParen(dmpl.distribuicoesAno, true)}</td>
                  <td className="py-1.5 text-right tabular-nums font-bold text-[#7a2d2d]">{fmtParen(dmpl.distribuicoesAno, true)}</td>
                </tr>
                <tr className="border-t-2 border-[#1c1c1a]">
                  <td className="py-3 font-bold uppercase tracking-wide text-[12px]">Saldo em 31 de dezembro de {dreYear}</td>
                  <td className="py-3 text-right tabular-nums font-bold">{formatBRL(dmpl.capitalSocial)}</td>
                  <td className="py-3 text-right tabular-nums font-bold text-accent-500">{formatBRL(dmpl.saldoFinal)}</td>
                  <td className="py-3 text-right tabular-nums font-bold">{formatBRL(dmpl.capitalSocial + dmpl.saldoFinal)}</td>
                </tr>
              </tbody>
            </table>
            <p className="text-[10px] text-slate-500 mt-8 pt-3 border-t border-slate-300 font-sans leading-relaxed">
              {dmpl.isAproximado
                ? 'Para exercícios anteriores ao corrente, os Lucros Acumulados são apurados por regime de caixa puro e podem não refletir exatamente o saldo de Contas a Receber/Pagar em aberto daquela data, que o sistema não mantém em histórico.'
                : 'Saldo de Lucros Acumulados em 31 de dezembro consistente com o apresentado no Balanço Patrimonial.'}
              {' '}Demonstrativo gerado para fins gerenciais, com base nos lançamentos registrados no sistema.
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
