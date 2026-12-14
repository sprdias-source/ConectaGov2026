import {
  LayoutDashboard, FolderKanban, Wallet, CalendarRange, FileBarChart,
  Receipt, FileSignature, Users, Calculator, ShieldCheck, Target, FileText, UserCog, UserCircle,
  DollarSign, ScrollText, ClipboardList, BookOpen, ClipboardCheck, Percent, LayoutGrid, CalendarDays, Sun, type LucideIcon,
} from 'lucide-react'
export interface NavItem {
  key: string
  label: string
  path: string
  icon: LucideIcon
}
export interface NavGroup {
  label: string
  items: NavItem[]
}
// Agrupado por finalidade em vez de uma lista plana — com 11 telas, uma
// parede única de itens idênticos dificulta achar o que se procura.
// Cada grupo carrega um pequeno cabeçalho (sem caixa, só tipografia) para
// quebrar a repetição visual sem adicionar mais ruído de UI.
export const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Operação',
    items: [
      { key: 'dashboard', label: 'Dashboard', path: '/', icon: LayoutDashboard },
      { key: 'licitacoes', label: 'Licitações', path: '/kanban', icon: LayoutGrid },
      { key: 'cadastros', label: 'Cadastros', path: '/cadastros', icon: FolderKanban },
      { key: 'contas', label: 'Transações', path: '/contas', icon: Wallet },
      { key: 'extrato', label: 'Extrato OFX', path: '/extrato', icon: FileText },
      { key: 'fluxo', label: 'Fluxo de Caixa', path: '/fluxo', icon: CalendarRange },
    ],
  },
  {
    label: 'Licitações',
    items: [
      { key: 'hoje', label: 'Hoje', path: '/hoje', icon: Sun },
      { key: 'agenda', label: 'Agenda', path: '/agenda', icon: CalendarDays },
      { key: 'central-prazos-documentacao', label: 'Prazos — Documentação', path: '/central-prazos/documentacao', icon: ScrollText },
      { key: 'central-prazos-financeiro', label: 'Prazos — Financeiro', path: '/central-prazos/financeiro', icon: Wallet },
      { key: 'pendencias', label: 'Pendências', path: '/pendencias', icon: ClipboardList },
      { key: 'calculadora-preco', label: 'Calculadora de Preço', path: '/calculadora-preco', icon: Percent },
    ],
  },
  {
    label: 'Documentos',
    items: [
      { key: 'emissao-nfse', label: 'Emissão de NFS-e', path: '/emissao-nfse', icon: ScrollText },
      { key: 'modelos', label: 'Banco de Modelos', path: '/modelos', icon: BookOpen },
      { key: 'recibos', label: 'Recibos/Orç', path: '/recibos', icon: Receipt },
      { key: 'contratos', label: 'Contratos', path: '/contratos', icon: FileSignature },
    ],
  },
  {
    label: 'Gestão',
    items: [
      { key: 'bi-concorrencia', label: 'BI Concorrência', path: '/bi-concorrencia', icon: Target },
      { key: 'rentabilidade', label: 'Rentabilidade', path: '/rentabilidade', icon: DollarSign },
      { key: 'execucao-contratos', label: 'Execução de Contratos', path: '/execucao-contratos', icon: ClipboardCheck },
      { key: 'relatorios', label: 'Relatórios', path: '/relatorios', icon: FileBarChart },
      { key: 'funcionarios', label: 'Funcionários', path: '/funcionarios', icon: Users },
      { key: 'contabilidade', label: 'Contabilidade', path: '/contabilidade', icon: Calculator },
    ],
  },
  {
    label: 'Sistema',
    items: [
      { key: 'usuarios', label: 'Usuários', path: '/usuarios', icon: UserCog },
      { key: 'minha-conta', label: 'Minha Conta', path: '/minha-conta', icon: UserCircle },
      { key: 'diagnostico', label: 'Diagnóstico', path: '/diagnostico', icon: ShieldCheck },
    ],
  },
]
// Mantido para qualquer código que ainda dependa da lista plana.
export const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items)
