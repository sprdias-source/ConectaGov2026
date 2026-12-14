import { useMemo } from 'react'
import { ScrollText } from 'lucide-react'
import { PageHeader } from '../components/ui/Primitives'
import { usePrazosItens, TIPOS_DOCUMENTACAO } from '../hooks/usePrazosItens'
import ListaPrazos from '../components/prazos/ListaPrazos'

export default function CentralPrazosDocumentacaoPage() {
  const { itens: todosOsItens, isLoading } = usePrazosItens()
  const itens = useMemo(() => todosOsItens.filter((i) => TIPOS_DOCUMENTACAO.includes(i.tipo)), [todosOsItens])

  return (
    <div className="pb-10">
      <PageHeader
        title="Central de Prazos — Documentação"
        subtitle="Pregões próximos, certidões vencendo, plataformas e oportunidades aguardando resposta"
        icon={ScrollText}
      />
      <div className="px-6 mt-4">
        <ListaPrazos
          itens={itens}
          isLoading={isLoading}
          emptyIcon={ScrollText}
          emptyTitle="Nenhum prazo de documentação urgente"
          emptyDescription="Nada vencendo nos próximos 15 dias, nem certidões críticas. Tudo em dia."
        />
      </div>
    </div>
  )
}
