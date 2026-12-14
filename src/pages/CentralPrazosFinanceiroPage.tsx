import { useMemo } from 'react'
import { Wallet } from 'lucide-react'
import { PageHeader } from '../components/ui/Primitives'
import { usePrazosItens, TIPOS_FINANCEIRO } from '../hooks/usePrazosItens'
import ListaPrazos from '../components/prazos/ListaPrazos'

export default function CentralPrazosFinanceiroPage() {
  const { itens: todosOsItens, isLoading } = usePrazosItens()
  const itens = useMemo(() => todosOsItens.filter((i) => TIPOS_FINANCEIRO.includes(i.tipo)), [todosOsItens])

  return (
    <div className="pb-10">
      <PageHeader
        title="Central de Prazos — Financeiro"
        subtitle="Contas a pagar/receber, empenhos pendentes e repasses de comissão atrasados"
        icon={Wallet}
      />
      <div className="px-6 mt-4">
        <ListaPrazos
          itens={itens}
          isLoading={isLoading}
          emptyIcon={Wallet}
          emptyTitle="Nenhum prazo financeiro urgente"
          emptyDescription="Nada vencendo nos próximos 15 dias. Tudo em dia."
        />
      </div>
    </div>
  )
}
