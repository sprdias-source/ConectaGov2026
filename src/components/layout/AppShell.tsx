import { type ReactNode, useEffect, useRef, useState } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import {
  Eye, EyeOff, Menu, X, ChevronLeft, ChevronRight, ChevronDown, Wallet,
  CreditCard, ShieldCheck, LogOut, Download, Sun, Moon, Search,
} from 'lucide-react'
import { NAV_GROUPS, NAV_ITEMS } from './navConfig'
import GlobalSearch from './GlobalSearch'
import NotificationBell from './NotificationBell'
import { useAuth } from '../../hooks/useAuth'
import { useTheme } from '../../hooks/useTheme'
import { useFinancialAccounts } from '../../hooks/useFinancialAccounts'
import { useTransactions, isRepasseAtrasado, statusExibidoTransacao } from '../../hooks/useTransactions'
import { useAccountBalances, formatBRL } from '../../hooks/useAccountBalances'
import { useBackup } from '../../hooks/useBackup'
import { useAllClientDocuments } from '../../hooks/useClientDocuments'
import { useAllClientPlatforms, calcPlatformStatus } from '../../hooks/useClientPlatforms'
import { useOpportunities, calcOpportunityStatus } from '../../hooks/useOpportunities'
import { useEmpenhos, calcEmpenhoVencimentoStatus } from '../../hooks/useEmpenhos'
import ResolverCaptchaModal from '../robos/ResolverCaptchaModal'
import ConvitesEquipeModal from '../usuarios/ConvitesEquipeModal'

export default function AppShell({ children }: { children: ReactNode }) {
  const { user, signOut } = useAuth()
  const { theme, toggleTheme } = useTheme()
  const navigate = useNavigate()
  const { accounts } = useFinancialAccounts()
  const { transactions } = useTransactions()
  const { standardAccounts, creditCards, balances, patrimonioTotal, unlinkedPaidCount } = useAccountBalances(accounts, transactions)
  const { exportBackup, isExporting } = useBackup()
  const { documents: clientDocuments } = useAllClientDocuments()
  const { clientPlatforms } = useAllClientPlatforms()
  const { opportunities } = useOpportunities()
  const { empenhos } = useEmpenhos()

  const [patrimonioVisible, setPatrimonioVisible] = useState(true)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('cg_sidebar_collapsed') === 'true'
    } catch {
      return false
    }
  })
  // Com a sidebar recolhida (só ícones), passar o mouse por cima "espia" o
  // menu completo por cima do conteúdo, sem alterar o estado recolhido
  // salvo — só uma revelação temporária. O timeout no "sair" evita que o
  // menu suma se o mouse só passar de raspão a caminho do painel.
  const [peeking, setPeeking] = useState(false)
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const abrirEspiada = () => {
    if (peekTimer.current) clearTimeout(peekTimer.current)
    setPeeking(true)
  }
  const fecharEspiadaComAtraso = () => {
    peekTimer.current = setTimeout(() => setPeeking(false), 150)
  }

  // Busca global — Ctrl+K (Windows/Linux) ou Cmd+K (Mac), de qualquer tela.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen(true)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  // Ausência de uma chave no objeto salvo = grupo aberto (padrão pra quem
  // nunca mexeu nisso, e também pra qualquer grupo novo que apareça depois
  // sem precisar migrar o valor salvo).
  const [gruposAbertos, setGruposAbertos] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem('cg_grupos_menu_abertos')
      return raw ? JSON.parse(raw) : {}
    } catch {
      return {}
    }
  })

  const toggleCollapsed = () => {
    const next = !collapsed
    setCollapsed(next)
    try {
      localStorage.setItem('cg_sidebar_collapsed', String(next))
    } catch {
      // Navegação privada, cota estourada, etc. — o estado colapsado
      // continua valendo na sessão atual, só não persiste pra próxima.
    }
  }

  const toggleGrupo = (label: string) => {
    setGruposAbertos((atual) => {
      const proximo = { ...atual, [label]: !(atual[label] ?? true) }
      try {
        localStorage.setItem('cg_grupos_menu_abertos', JSON.stringify(proximo))
      } catch {
        // Navegação privada, cota estourada, etc. — o grupo continua
        // abrindo/fechando na sessão atual, só não persiste pra próxima.
      }
      return proximo
    })
  }

  const handleSignOut = async () => {
    await signOut()
    navigate('/')
  }

  // Contagem de itens urgentes pros badges das duas Central de Prazos —
  // Documentação (certidões vencendo/vencidas + plataformas vencendo/
  // vencidas + oportunidades urgentes/vencidas, edital enviado ao cliente
  // sem resposta) e Financeiro (lançamentos financeiros atrasados +
  // empenhos vencendo/vencidos + comissões cuja prefeitura já liquidou mas
  // o cliente ainda não repassou). Mantido simples de propósito — o
  // detalhe completo (incluindo pregões próximos) fica só em cada tela,
  // aqui é só o "chame a atenção".
  const alertasDocumentacao =
    clientDocuments.filter((d) => d.status === 'vencendo' || d.status === 'vencido').length +
    clientPlatforms.filter((cp) => {
      const status = calcPlatformStatus(cp.dataVencimento, cp.diasAvisoVencimento)
      return status === 'vencendo' || status === 'vencida'
    }).length +
    opportunities.filter((o) => {
      const status = calcOpportunityStatus(o)
      return status === 'urgente' || status === 'vencida'
    }).length
  const alertasFinanceiro =
    transactions.filter((t) => statusExibidoTransacao(t) === 'Atrasado').length +
    empenhos.filter((e) => {
      if (!e.isActive || e.status === 'Cancelado') return false
      const status = calcEmpenhoVencimentoStatus(e.dataVencimento)
      return status === 'vencendo' || status === 'vencido'
    }).length +
    transactions.filter(isRepasseAtrasado).length
  const alertasPorNavKey: Record<string, number> = {
    'central-prazos-documentacao': alertasDocumentacao,
    'central-prazos-financeiro': alertasFinanceiro,
  }

  // Conteúdo completo do menu (busca, patrimônio, contas/cartões, grupos de
  // navegação) — reaproveitado tanto no painel expandido normal quanto na
  // "espiada" que aparece flutuando quando o menu recolhido recebe hover.
  const sidebarBody = (
    <>
      <button
        onClick={() => setSearchOpen(true)}
        className="flex items-center gap-2 px-3 py-2 bg-base-900/60 border border-base-700/50 rounded-lg text-base-500 hover:text-base-300 hover:border-base-600 transition text-left"
      >
        <Search className="w-3.5 h-3.5 shrink-0" />
        <span className="text-[12px] flex-1">Buscar...</span>
        <span className="text-[10px] font-mono border border-base-700 rounded px-1.5 py-0.5">Ctrl+K</span>
      </button>

      <div className="bg-base-900/60 border border-base-700/50 rounded-xl p-3 shadow-sm">
        <div className="flex justify-between items-center text-base-400">
          <span className="text-[9px] font-bold tracking-widest uppercase">Patrimônio Total</span>
          <button onClick={() => setPatrimonioVisible((v) => !v)} className="text-base-500 hover:text-base-200 transition">
            {patrimonioVisible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
          </button>
        </div>
        <div className={`text-xl font-extrabold mt-1 font-mono tabular-nums tracking-tight ${patrimonioTotal >= 0 ? 'text-positive-400' : 'text-negative-400'}`}>
          {patrimonioVisible ? formatBRL(patrimonioTotal) : 'R$ ••••••'}
        </div>
        {unlinkedPaidCount > 0 && (
          <p className="text-[9px] text-warning-400 mt-1.5 leading-tight">
            {unlinkedPaidCount} lançamento(s) pago(s) sem conta vinculada não entram nesse total.
          </p>
        )}
      </div>

      <NavSection
        icon={<Wallet className="w-3.5 h-3.5 text-accent-400" />}
        label="Contas"
        empty="Nenhuma conta"
        items={standardAccounts.map((a) => ({
          key: a.id,
          name: a.name,
          value: balances.get(a.id) ?? 0,
          positiveColor: 'text-positive-400',
          negativeColor: 'text-negative-400',
        }))}
        visible={patrimonioVisible}
      />

      <NavSection
        icon={<CreditCard className="w-3.5 h-3.5 text-accent-400" />}
        label="Cartões"
        empty="Nenhum cartão"
        items={creditCards.map((a) => ({
          key: a.id,
          name: a.name,
          value: -(balances.get(a.id) ?? 0),
          positiveColor: 'text-negative-400',
          negativeColor: 'text-negative-400',
        }))}
        visible={patrimonioVisible}
      />

      {accounts.filter((a) => a.type === 'INTERNO').length > 0 && (
        <div className="mt-1">
          <p className="px-2.5 text-[9px] font-bold uppercase tracking-widest text-base-600 mb-1">Caixa Interno</p>
          {accounts.filter((a) => a.type === 'INTERNO').map((a) => {
            // Calcula o saldo desta conta interna isoladamente — nunca
            // entra no patrimônio nem em qualquer outro cálculo.
            const saldoInterno = transactions
              .filter((t) => t.status === 'Pago' && t.accountId === a.id)
              .reduce((s, t) => s + (t.type === 'Receber' ? t.value : -t.value), a.startingBalance)
            return (
              <div key={a.id} className="flex items-center justify-between px-2.5 py-1.5">
                <span className="text-[12px] text-base-500 truncate">{a.name}</span>
                <span className={`text-[12px] font-mono font-semibold ml-2 shrink-0 ${saldoInterno >= 0 ? 'text-base-400' : 'text-negative-400'}`}>
                  {formatBRL(saldoInterno)}
                </span>
              </div>
            )
          })}
        </div>
      )}

      <nav className="flex flex-col gap-3 mt-1">
        {NAV_GROUPS.map((group) => {
          const aberto = gruposAbertos[group.label] ?? true
          return (
            <div key={group.label} className="flex flex-col gap-0.5">
              <button
                onClick={() => toggleGrupo(group.label)}
                className="flex items-center justify-between px-2.5 mb-0.5 text-[9px] font-bold uppercase tracking-widest text-base-600 hover:text-base-400 transition"
              >
                {group.label}
                <ChevronDown className={`w-3 h-3 shrink-0 transition-transform ${aberto ? '' : '-rotate-90'}`} />
              </button>
              {aberto && group.items.map((item) => (
                <NavLink
                  key={item.key}
                  to={item.path}
                  onClick={() => { setMobileOpen(false); setPeeking(false) }}
                  className={({ isActive }) =>
                    `relative flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium transition ${
                      isActive
                        ? 'bg-[var(--nav-active-bg)] text-accent-300 border border-[var(--nav-active-border)] before:content-[""] before:absolute before:left-0 before:top-1/4 before:bottom-1/4 before:w-[3px] before:rounded-full before:bg-accent-400'
                        : 'text-base-400 hover:text-base-100 hover:bg-base-850 border border-transparent'
                    }`
                  }
                >
                  <item.icon className="w-4 h-4 shrink-0" />
                  {item.label}
                  {(alertasPorNavKey[item.key] ?? 0) > 0 && (
                    <span className="ml-auto text-[10px] font-bold bg-negative-500 text-white rounded-full min-w-[18px] h-[18px] px-1 flex items-center justify-center shrink-0">
                      {alertasPorNavKey[item.key] > 9 ? '9+' : alertasPorNavKey[item.key]}
                    </span>
                  )}
                </NavLink>
              ))}
            </div>
          )
        })}
      </nav>
    </>
  )

  return (
    <div className="min-h-screen bg-base-950 flex flex-col lg:flex-row text-base-100 font-sans antialiased selection:bg-accent-500/30">
      {/* Mobile header */}
      <div className="lg:hidden bg-base-900 border-b border-base-700/60 px-4 py-3 flex justify-between items-center z-50 sticky top-0">
        <div className="flex items-center gap-2">
          <img src="/logo-icon.png" alt="ConectaGov" className="w-7 h-7 rounded-lg object-cover" />
          <span className="font-display font-bold text-sm">Conecta<span className="text-positive-400">Gov</span></span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setSearchOpen(true)}
            title="Buscar (Ctrl+K)"
            className="p-1.5 text-base-400 hover:text-base-100 rounded"
          >
            <Search className="w-4 h-4" />
          </button>
          <button
            onClick={toggleTheme}
            title={theme === 'dark' ? 'Modo claro' : 'Modo escuro'}
            className="p-1.5 text-base-400 hover:text-base-100 rounded"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <NotificationBell />
          <button
            onClick={() => setPatrimonioVisible((v) => !v)}
            className="p-1.5 text-base-400 hover:text-base-100 rounded"
          >
            {patrimonioVisible ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
          </button>
          <button
            onClick={() => setMobileOpen((v) => !v)}
            className="p-2 text-base-300 hover:text-base-100 hover:bg-base-800 rounded-lg transition"
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 bg-sidebar border-r border-base-700/50 flex flex-col justify-between z-40 transition-all duration-300
          ${collapsed ? 'w-16 p-3' : 'w-64 p-4'}
          lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${mobileOpen ? 'translate-x-0' : '-translate-x-full lg:flex'}`}
      >
        {collapsed ? (
          <div
            className="relative flex flex-col gap-3 items-center flex-1 py-1 min-h-0"
            onMouseEnter={abrirEspiada}
            onMouseLeave={fecharEspiadaComAtraso}
          >
            <div className="pb-3 border-b border-base-800 w-full flex flex-col items-center gap-2 shrink-0">
              <div className="relative">
                <img src="/logo-icon.png" alt="ConectaGov" className="w-8 h-8 rounded-lg object-cover" />
                {theme === 'light' && (
                  <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-lime border-2 border-sidebar" />
                )}
              </div>
              <button
                onClick={toggleCollapsed}
                title="Expandir menu"
                className="p-1 rounded bg-base-850 hover:bg-base-800 text-base-400 hover:text-base-100 border border-base-700 transition"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={toggleTheme}
                title={theme === 'dark' ? 'Modo claro' : 'Modo escuro'}
                className="p-1 rounded bg-base-850 hover:bg-base-800 text-base-400 hover:text-base-100 border border-base-700 transition"
              >
                {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              </button>
              <button
                onClick={() => setSearchOpen(true)}
                title="Buscar (Ctrl+K)"
                className="p-1 rounded bg-base-850 hover:bg-base-800 text-base-400 hover:text-base-100 border border-base-700 transition"
              >
                <Search className="w-3.5 h-3.5" />
              </button>
            </div>

            <nav className="flex flex-col gap-1 w-full items-center overflow-y-auto flex-1">
              {NAV_ITEMS.map((item) => (
                <NavLink
                  key={item.key}
                  to={item.path}
                  title={item.label}
                  onClick={() => setPeeking(false)}
                  className={({ isActive }) =>
                    `relative w-9 h-9 rounded-lg flex items-center justify-center shrink-0 transition ${
                      isActive
                        ? 'bg-[var(--nav-active-bg)] text-accent-300 border border-[var(--nav-active-border)] before:content-[""] before:absolute before:left-0 before:top-1/4 before:bottom-1/4 before:w-[3px] before:rounded-full before:bg-accent-400'
                        : 'text-base-400 hover:text-base-100 hover:bg-base-850 border border-transparent'
                    }`
                  }
                >
                  <item.icon className="w-4 h-4" />
                  {(alertasPorNavKey[item.key] ?? 0) > 0 && (
                    <span className="absolute -top-1 -right-1 text-[9px] font-bold bg-negative-500 text-white rounded-full min-w-[15px] h-[15px] px-0.5 flex items-center justify-center">
                      {alertasPorNavKey[item.key] > 9 ? '9+' : alertasPorNavKey[item.key]}
                    </span>
                  )}
                </NavLink>
              ))}
            </nav>

            <div
              onClick={() => setPatrimonioVisible((v) => !v)}
              className="bg-base-900/60 border border-base-700/50 rounded-xl p-2.5 text-center cursor-pointer hover:bg-base-900 transition w-full flex flex-col items-center gap-1 shadow-sm shrink-0"
              title={`Patrimônio: ${patrimonioVisible ? formatBRL(patrimonioTotal) : '••••'}`}
            >
              <Wallet className="w-4 h-4 text-accent-400" />
              <span className={`text-[8px] font-bold ${patrimonioTotal >= 0 ? 'text-positive-400' : 'text-negative-400'}`}>
                {patrimonioVisible ? (patrimonioTotal >= 0 ? '+' : '−') : '••'}
              </span>
            </div>

            {/* "Espiada": ao passar o mouse com o menu recolhido, mostra o
                painel completo flutuando por cima do conteúdo — sem alterar
                o estado recolhido/expandido salvo (esse continua manual,
                pelo botão de seta). */}
            {peeking && (
              <div className="absolute left-full top-0 ml-2 w-64 max-h-[calc(100vh-2rem)] bg-sidebar border border-base-700/50 rounded-xl shadow-2xl z-50 p-4 flex flex-col gap-5 overflow-y-auto animate-fade-in">
                {sidebarBody}
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-5 flex-1 overflow-y-auto">
            <div className="pb-3 border-b border-base-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="relative">
                  <img src="/logo-icon.png" alt="ConectaGov" className="w-8 h-8 rounded-lg object-cover" />
                  {theme === 'light' && (
                    <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-lime border-2 border-sidebar" />
                  )}
                </div>
                <span className="font-display font-bold text-sm tracking-tight">Conecta<span className="text-positive-400">Gov</span></span>
              </div>
              <div className="flex items-center gap-1">
                <NotificationBell />
                <button
                  onClick={toggleTheme}
                  title={theme === 'dark' ? 'Modo claro' : 'Modo escuro'}
                  className="p-1 rounded bg-base-850 hover:bg-base-800 text-base-400 hover:text-base-100 border border-base-700 transition"
                >
                  {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                </button>
                <button
                  onClick={toggleCollapsed}
                  title="Recolher menu"
                  className="p-1 rounded bg-base-850 hover:bg-base-800 text-base-400 hover:text-base-100 border border-base-700 transition"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {sidebarBody}
          </div>
        )}

        <div className="pt-3 border-t border-base-800 flex flex-col gap-2 shrink-0">
          {collapsed ? (
            <div className="flex flex-col gap-2 items-center">
              <button onClick={() => exportBackup()} disabled={isExporting} title="Exportar backup" className="p-2 rounded-lg bg-base-850 text-base-400 hover:text-accent-300 border border-base-700">
                <Download className="w-4 h-4" />
              </button>
              <button onClick={handleSignOut} title="Sair" className="p-2 rounded-lg bg-base-850 text-base-400 hover:text-negative-400 border border-base-700">
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <>
              <div className="bg-positive-500/10 border border-positive-500/25 rounded-lg p-2.5 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-positive-400 shrink-0" />
                <div className="text-xs leading-tight min-w-0">
                  <div className="font-semibold text-base-200 truncate">{user?.email}</div>
                  <p className="text-[10px] text-base-500 mt-0.5 flex items-center gap-1">
                    {theme === 'light' && <span className="w-1.5 h-1.5 rounded-full bg-lime shrink-0" />}
                    Sessão segura e ativa
                  </p>
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => exportBackup()}
                  disabled={isExporting}
                  className="flex-1 flex items-center justify-center gap-1.5 text-[11px] font-semibold text-base-300 hover:text-accent-300 bg-base-850 hover:bg-base-800 border border-base-700 rounded-lg py-1.5 transition disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  {isExporting ? 'Exportando...' : 'Backup'}
                </button>
                <button
                  onClick={handleSignOut}
                  className="flex items-center justify-center gap-1.5 text-[11px] font-semibold text-base-300 hover:text-negative-400 bg-base-850 hover:bg-base-800 border border-base-700 rounded-lg py-1.5 px-3 transition"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
            </>
          )}
        </div>
      </aside>

      {mobileOpen && (
        <div
          className="fixed inset-0 bg-black/60 z-30 lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      <main className="flex-1 min-w-0 min-h-screen">
        <div key="content" className="animate-fade-in w-full min-h-full">
          {children}
        </div>
      </main>

      <ResolverCaptchaModal />
      <ConvitesEquipeModal />
      <GlobalSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  )
}

interface NavSectionItem {
  key: string
  name: string
  value: number
  positiveColor: string
  negativeColor: string
}

function NavSection({
  icon, label, items, empty, visible,
}: { icon: ReactNode; label: string; items: NavSectionItem[]; empty: string; visible: boolean }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5 px-1">
        {icon}
        <span className="text-[9px] font-extrabold text-base-500 uppercase tracking-widest">{label}</span>
      </div>
      <div className="flex flex-col gap-1 bg-base-900/40 border border-base-800/60 rounded-lg p-2 shadow-sm">
        {items.length === 0 ? (
          <div className="text-[10px] text-base-500 italic px-1 py-0.5">{empty}</div>
        ) : (
          items.map((it) => {
            const isPositive = it.value >= 0
            return (
              <div key={it.key} className="flex justify-between items-center text-xs py-1 px-1 hover:bg-base-850 rounded transition">
                <span className="text-base-300 font-medium truncate max-w-[120px]">{it.name}</span>
                <span className={`font-bold font-mono tabular-nums ${isPositive ? it.positiveColor : it.negativeColor}`}>
                  {visible ? formatBRL(it.value) : 'R$ •••'}
                </span>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
