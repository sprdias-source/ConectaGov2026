import { useMemo } from 'react'
import { Users, Percent } from 'lucide-react'
import { Card } from '../ui/Primitives'
import { formatBRL, contasInternasIds } from '../../hooks/useAccountBalances'
import { useEmployees } from '../../hooks/useEmployees'
import { useTransactions } from '../../hooks/useTransactions'
import { useFinancialAccounts } from '../../hooks/useFinancialAccounts'
import { useSimplesNacional } from '../../hooks/useSimplesNacional'
import { useRegimeTributario } from '../../hooks/useRegimeTributario'
import { todayLocalISO } from '../../lib/dateUtils'

// "Folha de salários, incluídos encargos" pro Fator R (LC 123/2006 art.
// 18 §5º-J) inclui o FGTS efetivamente recolhido, não só Folha + Pró-labore
// — sem ele, o Fator R sai sistematicamente abaixo do real e pode indicar
// uma troca de anexo tributário (III → V) que na verdade não é devida.
const CATEGORIAS_FOLHA_LIQUIDO = ['Folha de Pagamento', 'Pró-Labore']
// Guias de INSS/IRRF retidas na fonte — lançadas à parte (consolidadas por
// competência, ver upsertEncargoConsolidado em FuncionariosPage.tsx), nunca
// descontadas do valor da própria transação de Folha/Pró-labore (que grava
// o LÍQUIDO já pago ao colaborador). Somar essas guias de volta reconstrói
// o valor BRUTO que o Fator R exige — sem isso, o numerador saía
// sistematicamente abaixo do valor real, subestimando o Fator R.
const CATEGORIAS_GUIAS_ENCARGO = ['INSS a Recolher (GPS)', 'IRRF a Recolher (DARF)', 'FGTS a Recolher']
const CATEGORIAS_FOLHA = [...CATEGORIAS_FOLHA_LIQUIDO, ...CATEGORIAS_GUIAS_ENCARGO]

export default function AbaPessoal() {
  const { employees } = useEmployees()
  const { transactions } = useTransactions()
  const { accounts } = useFinancialAccounts()
  const { calcularRbt12 } = useSimplesNacional()
  const { vigente } = useRegimeTributario()

  const activeEmployees = employees.filter((e) => e.isActive)
  const competenciaAtual = todayLocalISO().slice(0, 7)

  // Lançamento vinculado a uma conta Caixa Interno (fictícia, controle
  // pessoal) não é folha de pagamento de verdade — mesma regra do
  // Patrimônio em useAccountBalances.ts.
  const transactionsReais = useMemo(() => {
    const internalIds = contasInternasIds(accounts)
    return transactions.filter((t) => !internalIds.has(t.accountId ?? ''))
  }, [transactions, accounts])

  const folhaMesAtual = useMemo(
    () => transactionsReais
      .filter((t) => t.type === 'Pagar' && CATEGORIAS_FOLHA.includes(t.category) && t.dueDate.slice(0, 7) === competenciaAtual)
      .reduce((s, t) => s + t.value, 0),
    [transactionsReais, competenciaAtual]
  )

  // Fator R: (folha + pró-labore dos últimos 12 meses) ÷ RBT12 — define se o
  // anexo correto do Simples Nacional é III (≥28%) ou V (<28%). Só faz
  // sentido enquanto o regime vigente for Simples Nacional.
  //
  // Janela idêntica à de calcularRbt12 (useSimplesNacional.ts): os 12 meses
  // ANTERIORES à competência atual, SEM incluir o mês corrente (que ainda
  // nem fechou) — antes, essa janela ia de mes-12 até mes-1 (ambos
  // inclusive) e por isso incluía o mês corrente, enquanto o RBT12 (usado
  // como denominador logo abaixo) parava no mês anterior: numerador e
  // denominador comparavam períodos diferentes dentro da mesma fração.
  const { folha12Meses, rbt12, fatorR } = useMemo(() => {
    const [ano, mes] = competenciaAtual.split('-').map(Number)
    const fim = new Date(ano, mes - 1, 1)
    const inicio = new Date(ano, mes - 13, 1)

    const folha = transactionsReais
      .filter((t) => t.type === 'Pagar' && CATEGORIAS_FOLHA.includes(t.category))
      .filter((t) => {
        const d = new Date(t.dueDate + 'T12:00:00')
        // Guias de INSS/IRRF/FGTS vencem no dia 20 do mês SEGUINTE à
        // competência que as gerou (nextMonthDay20, FuncionariosPage.tsx)
        // — diferente da Folha de Pagamento/Pró-labore, lançada no dia 05
        // da PRÓPRIA competência. Volta 1 mês pra recuperar a competência
        // de origem da guia antes de testar contra a janela — sem isso, a
        // guia de uma competência contava na janela do mês seguinte à
        // transação de folha correspondente.
        const ehGuiaDeEncargo = CATEGORIAS_GUIAS_ENCARGO.includes(t.category)
        const dMes = new Date(d.getFullYear(), d.getMonth() - (ehGuiaDeEncargo ? 1 : 0), 1)
        return dMes >= inicio && dMes < fim
      })
      .reduce((s, t) => s + t.value, 0)
    const rbt = calcularRbt12(competenciaAtual)
    return { folha12Meses: folha, rbt12: rbt, fatorR: rbt > 0 ? (folha / rbt) * 100 : 0 }
  }, [transactionsReais, competenciaAtual, calcularRbt12])

  return (
    <div className="px-6 mt-4 pb-10 flex flex-col gap-4">
      <Card className="p-5">
        <div className="flex items-center gap-2 mb-1">
          <Users className="w-4 h-4 text-accent-400" />
          <h3 className="text-sm font-bold text-base-100">Folha do Mês</h3>
        </div>
        <p className="text-[12px] text-base-500 mb-3">Vem da tela Funcionários — sem cadastro duplicado aqui.</p>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
          <div className="bg-base-900 border border-base-800 rounded-lg p-3">
            <p className="text-[10px] uppercase text-base-500 font-bold">Colaboradores Ativos</p>
            <p className="text-[16px] font-extrabold text-base-100">{activeEmployees.length}</p>
          </div>
          <div className="bg-base-900 border border-base-800 rounded-lg p-3">
            <p className="text-[10px] uppercase text-base-500 font-bold">Folha + Pró-labore ({competenciaAtual})</p>
            <p className="text-[16px] font-extrabold font-mono text-base-100">{formatBRL(folhaMesAtual)}</p>
          </div>
        </div>
      </Card>

      {vigente?.regime === 'simples_nacional' && (
        <Card className="p-5">
          <div className="flex items-center gap-2 mb-1">
            <Percent className="w-4 h-4 text-accent-400" />
            <h3 className="text-sm font-bold text-base-100">Fator R</h3>
          </div>
          <p className="text-[12px] text-base-500 mb-3">
            (Folha + Pró-labore dos últimos 12 meses) ÷ RBT12 — define se o anexo correto é III (≥ 28%) ou V (&lt; 28%).
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="bg-base-900 border border-base-800 rounded-lg p-3">
              <p className="text-[10px] uppercase text-base-500 font-bold">Folha + Pró-labore (12m)</p>
              <p className="text-[15px] font-extrabold font-mono text-base-100">{formatBRL(folha12Meses)}</p>
            </div>
            <div className="bg-base-900 border border-base-800 rounded-lg p-3">
              <p className="text-[10px] uppercase text-base-500 font-bold">RBT12</p>
              <p className="text-[15px] font-extrabold font-mono text-base-100">{formatBRL(rbt12)}</p>
            </div>
            <div className="bg-base-900 border border-base-800 rounded-lg p-3">
              <p className="text-[10px] uppercase text-base-500 font-bold">Fator R</p>
              <p className={`text-[15px] font-extrabold font-mono ${fatorR >= 28 ? 'text-positive-400' : 'text-negative-400'}`}>
                {rbt12 > 0 ? `${fatorR.toFixed(1)}%` : '—'}
              </p>
            </div>
          </div>
          <div className="relative h-2.5 bg-base-800 rounded-full mt-4 overflow-hidden">
            <div className={`h-full rounded-full ${fatorR >= 28 ? 'bg-positive-500' : 'bg-negative-500'}`} style={{ width: `${Math.min(100, fatorR)}%` }} />
            <div className="absolute top-[-3px] w-0.5 h-4 bg-base-400" style={{ left: '28%' }} />
          </div>
          <p className="text-[10.5px] text-base-500 mt-3">
            {rbt12 <= 0
              ? 'Sem RBT12 suficiente ainda pra calcular.'
              : fatorR >= 28
                ? 'Acima do limite — Anexo III confirmado.'
                : 'Abaixo de 28% — o anexo correto pode ser o V, não o III. Confirme com o contador antes de trocar a vigência.'}
          </p>
        </Card>
      )}
    </div>
  )
}
