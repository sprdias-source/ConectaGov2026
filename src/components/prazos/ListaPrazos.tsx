import { Link } from 'react-router-dom'
import { ChevronRight, FileSpreadsheet, Gavel, Globe, Landmark, ShieldAlert, Wallet, Send, type LucideIcon } from 'lucide-react'
import { Card, EmptyState } from '../ui/Primitives'
import { SkeletonList } from '../ui/Skeleton'
import { formatBRL } from '../../hooks/useAccountBalances'
import type { ItemPrazo } from '../../hooks/usePrazosItens'

const iconFor = (tipo: ItemPrazo['tipo']): LucideIcon => {
  if (tipo === 'Pregão') return Gavel
  if (tipo === 'Certidão') return ShieldAlert
  if (tipo === 'Plataforma') return Globe
  if (tipo === 'Oportunidade') return Send
  if (tipo === 'Empenho') return FileSpreadsheet
  if (tipo === 'Repasse') return Landmark
  return Wallet
}

const corFor = (dias: number) => {
  if (dias < 0) return 'text-negative-400 bg-negative-500/10 border-negative-500/25'
  if (dias <= 3) return 'text-warning-400 bg-warning-500/10 border-warning-500/25'
  return 'text-base-300 bg-base-850/60 border-base-700/50'
}

const labelDias = (dias: number) => {
  if (dias < 0) return `Vencido há ${Math.abs(dias)} dia(s)`
  if (dias === 0) return 'Vence hoje'
  if (dias === 1) return 'Vence amanhã'
  return `Vence em ${dias} dias`
}

// Camada de apresentação da Central de Prazos, reaproveitada pelas duas
// telas em que ela foi dividida (Documentação e Financeiro) — cada uma só
// filtra `itens` (de usePrazosItens) pelos tipos que lhe cabem e manda pra
// cá, sem duplicar o card/empty-state/skeleton.
export default function ListaPrazos({
  itens, isLoading, emptyTitle, emptyDescription, emptyIcon,
}: {
  itens: ItemPrazo[]
  isLoading: boolean
  emptyTitle: string
  emptyDescription: string
  emptyIcon: LucideIcon
}) {
  if (isLoading) return <SkeletonList itens={5} />
  if (itens.length === 0) {
    return (
      <Card>
        <EmptyState icon={emptyIcon} title={emptyTitle} description={emptyDescription} />
      </Card>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      {itens.map((item) => {
        const Icon = iconFor(item.tipo)
        return (
          <Link key={item.key} to={item.link} className="block">
            <Card className={`p-3.5 flex items-center gap-3 border transition hover:brightness-125 cursor-pointer ${corFor(item.dias)}`}>
              <div className="p-2 rounded-lg bg-base-900/60 shrink-0">
                <Icon className="w-4 h-4" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[9px] font-bold uppercase tracking-wider opacity-70">{item.tipo}</span>
                </div>
                <p className="text-[13px] font-semibold text-base-100 truncate">{item.titulo}</p>
                <p className="text-[11px] text-base-500 truncate">{item.subtitulo}</p>
              </div>
              <div className="text-right shrink-0 flex items-center gap-2">
                <div>
                  <p className="text-[12px] font-bold">{labelDias(item.dias)}</p>
                  <p className="text-[10px] text-base-500">
                    {new Date(item.data + 'T12:00:00').toLocaleDateString('pt-BR')}
                    {item.valor !== undefined && ` — ${formatBRL(item.valor)}`}
                  </p>
                </div>
                <ChevronRight className="w-4 h-4 opacity-40" />
              </div>
            </Card>
          </Link>
        )
      })}
    </div>
  )
}
