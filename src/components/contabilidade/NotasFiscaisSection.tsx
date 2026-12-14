import { useMemo, useState } from 'react'
import { Plus, FileWarning, Link2, Trash2, Search, Check, Pencil, ChevronRight } from 'lucide-react'
import { Card, EmptyState, StatusBadge } from '../ui/Primitives'
import { Field, Input, Select, Button } from '../ui/FormControls'
import CurrencyInput from '../ui/CurrencyInput'
import ConfirmDialog from '../ui/ConfirmDialog'
import Modal from '../ui/Modal'
import { formatBRL } from '../../hooks/useAccountBalances'
import { useNotasFiscais } from '../../hooks/useNotasFiscais'
import { useTransactions } from '../../hooks/useTransactions'
import { useClients } from '../../hooks/useClients'
import { todayLocalISO } from '../../lib/dateUtils'
import type { NotaFiscalEmitida, Transaction } from '../../types/domain'

// Registro manual — hoje a emissão de NFS-e acontece fora do sistema (portal
// da prefeitura). O relatório de divergência só é confiável se toda nota
// emitida for registrada aqui.
export default function NotasFiscaisSection() {
  const { notasFiscais, addNotaFiscal, updateNotaFiscal, deleteNotaFiscal, vincularTransacoes } = useNotasFiscais()
  const { transactions } = useTransactions()
  const { clients } = useClients()

  const [formAberto, setFormAberto] = useState(false)
  const [editando, setEditando] = useState<NotaFiscalEmitida | null>(null)
  const [numero, setNumero] = useState('')
  const [clientId, setClientId] = useState('')
  const [dataEmissao, setDataEmissao] = useState(todayLocalISO())
  const [valor, setValor] = useState(0)
  const [descricao, setDescricao] = useState('')
  const [deleting, setDeleting] = useState<NotaFiscalEmitida | null>(null)
  const [busca, setBusca] = useState('')
  const [soSemVinculo, setSoSemVinculo] = useState(false)
  const [vinculando, setVinculando] = useState<NotaFiscalEmitida | null>(null)
  const [anosAbertos, setAnosAbertos] = useState<Set<string>>(new Set())
  const [mesesAbertos, setMesesAbertos] = useState<Set<string>>(new Set())
  const [inicializado, setInicializado] = useState(false)

  const clientName = (id: string | null) => clients.find((c) => c.id === id)?.name ?? '—'

  const recebiveisDisponiveis = useMemo(
    () => transactions.filter((t) => t.type === 'Receber').sort((a, b) => b.dueDate.localeCompare(a.dueDate)),
    [transactions]
  )

  const notasSemVinculo = notasFiscais.filter((n) => n.transactionIds.length === 0)
  const recebimentosSemNota = useMemo(() => {
    const vinculados = new Set(notasFiscais.flatMap((n) => n.transactionIds))
    return transactions.filter((t) => t.type === 'Receber' && t.status === 'Pago' && !vinculados.has(t.id))
  }, [transactions, notasFiscais])

  // Com o ano todo de notas registrado (60+), a lista crua fica difícil de
  // navegar — busca e o filtro "só sem vínculo" ajudam a achar o que falta.
  const notasFiltradas = useMemo(() => {
    let lista = notasFiscais
    if (soSemVinculo) lista = lista.filter((n) => n.transactionIds.length === 0)
    const termo = busca.trim().toLowerCase()
    if (termo) {
      lista = lista.filter(
        (n) =>
          (n.numero ?? '').toLowerCase().includes(termo) ||
          clientName(n.clientId).toLowerCase().includes(termo) ||
          String(n.valor).includes(termo)
      )
    }
    return lista
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notasFiscais, soSemVinculo, busca, clients])

  // Agrupado em dois níveis (ano -> mês de emissão) — com um ano inteiro de
  // notas a lista crua fica enorme, e o próximo ano só vai piorar isso.
  //
  // Dentro de cada mês: data de emissão manda (crescente); só quando duas
  // notas têm a mesma data o número desempata, do menor pro maior. Com data
  // primeiro, uma nota retroativa (lançada depois mas com data de emissão
  // mais antiga) aparece na posição cronológica real dela, não "no fim"
  // pelo número — é assim que o usuário confirmou que precisa, já que vai
  // lançar notas retroativas com data menor e numeração maior.
  const notasAgrupadas = useMemo(() => {
    const comparaNotas = (a: NotaFiscalEmitida, b: NotaFiscalEmitida) => {
      if (a.dataEmissao !== b.dataEmissao) return a.dataEmissao.localeCompare(b.dataEmissao)
      if (!a.numero && !b.numero) return 0
      if (!a.numero) return 1
      if (!b.numero) return -1
      return a.numero.localeCompare(b.numero, 'pt-BR', { numeric: true })
    }

    const porAno = new Map<string, Map<string, NotaFiscalEmitida[]>>()
    for (const n of notasFiltradas) {
      const ano = n.dataEmissao.slice(0, 4)
      const mes = n.dataEmissao.slice(0, 7)
      if (!porAno.has(ano)) porAno.set(ano, new Map())
      const porMes = porAno.get(ano)!
      if (!porMes.has(mes)) porMes.set(mes, [])
      porMes.get(mes)!.push(n)
    }
    for (const porMes of porAno.values()) {
      for (const itens of porMes.values()) itens.sort(comparaNotas)
    }
    return porAno
  }, [notasFiltradas])
  const anosOrdenados = useMemo(() => Array.from(notasAgrupadas.keys()).sort((a, b) => b.localeCompare(a)), [notasAgrupadas])

  // Abertura inicial, uma única vez quando as notas carregam: o ano corrente
  // (ou o mais recente com dados, se ainda não há nota nenhuma neste ano) e,
  // dentro dele, só o mês mais recente — o resto nasce fechado, só com o
  // resumo, pra não assustar com um ano inteiro de notas na tela. Ajustado
  // direto no corpo do componente (não num useEffect) — é o padrão do
  // próprio React pra "inicializar estado derivado assim que o dado externo
  // chega", sem o re-render extra que um efeito causaria. O guard usa state
  // (não ref) porque acessar `.current` durante o render não é permitido.
  if (!inicializado && notasFiscais.length > 0) {
    setInicializado(true)
    const anoAtual = todayLocalISO().slice(0, 4)
    const anosComDados = Array.from(new Set(notasFiscais.map((n) => n.dataEmissao.slice(0, 4)))).sort((a, b) => b.localeCompare(a))
    const anoParaAbrir = anosComDados.includes(anoAtual) ? anoAtual : anosComDados[0]
    if (anoParaAbrir) {
      setAnosAbertos(new Set([anoParaAbrir]))
      const mesesDoAno = Array.from(new Set(notasFiscais.filter((n) => n.dataEmissao.startsWith(anoParaAbrir)).map((n) => n.dataEmissao.slice(0, 7)))).sort((a, b) => b.localeCompare(a))
      if (mesesDoAno[0]) setMesesAbertos(new Set([mesesDoAno[0]]))
    }
  }

  // Com busca ou "só sem vínculo" ativo, todo ano/mês que tem resultado
  // mostra aberto — sem mexer no estado de abertura "manual", que volta a
  // valer assim que o filtro é limpo.
  const filtroAtivo = busca.trim() !== '' || soSemVinculo
  const anoAberto = (ano: string) => filtroAtivo || anosAbertos.has(ano)
  const mesAberto = (mes: string) => filtroAtivo || mesesAbertos.has(mes)
  const toggleAno = (ano: string) => setAnosAbertos((atual) => {
    const proximo = new Set(atual)
    if (proximo.has(ano)) proximo.delete(ano); else proximo.add(ano)
    return proximo
  })
  const toggleMes = (mes: string) => setMesesAbertos((atual) => {
    const proximo = new Set(atual)
    if (proximo.has(mes)) proximo.delete(mes); else proximo.add(mes)
    return proximo
  })

  const fecharForm = () => {
    setFormAberto(false)
    setEditando(null)
    setNumero('')
    setClientId('')
    setDataEmissao(todayLocalISO())
    setValor(0)
    setDescricao('')
  }

  const abrirNovo = () => {
    fecharForm()
    setFormAberto(true)
  }

  const abrirEdicao = (n: NotaFiscalEmitida) => {
    setEditando(n)
    setNumero(n.numero ?? '')
    setClientId(n.clientId ?? '')
    setDataEmissao(n.dataEmissao)
    setValor(n.valor)
    setDescricao(n.descricao ?? '')
    setFormAberto(true)
  }

  const salvar = () => {
    if (!valor || valor <= 0) return
    const payload = { numero: numero.trim() || null, clientId: clientId || null, dataEmissao, competencia: dataEmissao.slice(0, 7), valor, descricao: descricao.trim() || null }
    if (editando) {
      updateNotaFiscal.mutate({ ...editando, ...payload }, { onSuccess: fecharForm })
    } else {
      addNotaFiscal.mutate(payload, { onSuccess: fecharForm })
    }
  }

  return (
    <Card className="p-5">
      <div className="flex items-center justify-between mb-1">
        <h3 className="text-sm font-bold text-base-100">Notas Fiscais Emitidas</h3>
        <button onClick={() => (formAberto ? fecharForm() : abrirNovo())} className="flex items-center gap-1 text-[11.5px] font-semibold text-accent-400 hover:text-accent-300">
          <Plus className="w-3.5 h-3.5" /> Registrar nota fiscal
        </button>
      </div>
      <p className="text-[12px] text-base-500 mb-3">
        Registro manual — a emissão ainda acontece no portal da prefeitura, fora do sistema. Vincule cada nota ao recebimento correspondente pra conferir se bate.
      </p>

      {formAberto && (
        <div className="mb-4 pb-4 border-b border-base-800">
          {editando && <p className="text-[11.5px] font-bold text-accent-400 mb-2">Editando nota fiscal</p>}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Field label="Número da Nota (opcional)"><Input value={numero} onChange={(e) => setNumero(e.target.value)} placeholder="Ex: 2026/00123" /></Field>
            <Field label="Cliente">
              <Select value={clientId} onChange={(e) => setClientId(e.target.value)}>
                <option value="">Sem cliente vinculado</option>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
            <Field label="Data de Emissão"><Input type="date" value={dataEmissao} onChange={(e) => setDataEmissao(e.target.value)} /></Field>
            <Field label="Valor (R$)"><CurrencyInput value={valor} onChange={(v) => setValor(v ?? 0)} /></Field>
            <div className="md:col-span-2">
              <Field label="Descrição (opcional)"><Input value={descricao} onChange={(e) => setDescricao(e.target.value)} /></Field>
            </div>
            <div className="md:col-span-2 flex justify-end gap-2">
              <Button variant="secondary" onClick={fecharForm}>Cancelar</Button>
              <Button onClick={salvar} disabled={!valor || addNotaFiscal.isPending || updateNotaFiscal.isPending}>
                {addNotaFiscal.isPending || updateNotaFiscal.isPending ? 'Salvando...' : 'Salvar'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {notasFiscais.length === 0 ? (
        <EmptyState icon={FileWarning} title="Nenhuma nota registrada" description="Registre as notas fiscais já emitidas pra começar a conferência." />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-base-500" />
              <Input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar nota, cliente ou valor..." className="pl-8 w-full" />
            </div>
            <button
              onClick={() => setSoSemVinculo((v) => !v)}
              className={`flex items-center gap-1.5 text-[11.5px] font-semibold rounded-lg border px-3 py-2 transition shrink-0 ${
                soSemVinculo ? 'bg-accent-500/12 border-accent-500/30 text-accent-300' : 'bg-base-850 border-base-700 text-base-400 hover:text-base-200'
              }`}
            >
              Só sem vínculo
              <span className={`text-[10px] font-bold rounded-full px-1.5 min-w-[18px] text-center ${soSemVinculo ? 'bg-accent-400 text-base-950' : 'bg-base-700 text-base-300'}`}>
                {notasSemVinculo.length}
              </span>
            </button>
          </div>

          {notasFiltradas.length === 0 ? (
            <p className="text-[12px] text-base-500 text-center py-8">Nenhuma nota encontrada.</p>
          ) : (
            <div className="flex flex-col gap-2 mb-4">
              {anosOrdenados.map((ano) => {
                const mesesDoAno = notasAgrupadas.get(ano)!
                const itensDoAno = Array.from(mesesDoAno.values()).flat()
                const totalAno = itensDoAno.reduce((s, n) => s + n.valor, 0)
                const pendentesAno = itensDoAno.filter((n) => n.transactionIds.length === 0).length
                const aberto = anoAberto(ano)
                const mesesOrdenados = Array.from(mesesDoAno.keys()).sort((a, b) => b.localeCompare(a))
                return (
                  <div key={ano} className="flex flex-col gap-1.5">
                    <button
                      onClick={() => toggleAno(ano)}
                      className="flex items-center gap-2 bg-base-925 border border-base-700 rounded-lg px-3.5 py-2.5 text-left hover:bg-base-900 transition"
                    >
                      <ChevronRight className={`w-3.5 h-3.5 text-accent-400 shrink-0 transition-transform ${aberto ? 'rotate-90' : ''}`} />
                      <span className="text-[13.5px] font-bold text-base-100">{ano}</span>
                      <span className="text-[10.5px] text-base-500">{itensDoAno.length} nota{itensDoAno.length > 1 ? 's' : ''}</span>
                      <span className="ml-auto flex items-center gap-2">
                        {pendentesAno > 0 && (
                          <span className="text-[9.5px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 bg-negative-500/12 border border-negative-500/30 text-negative-400">
                            {pendentesAno} sem vínculo
                          </span>
                        )}
                        <span className="font-mono text-[12.5px] font-bold text-base-200">{formatBRL(totalAno)}</span>
                      </span>
                    </button>

                    {aberto && (
                      <div className="flex flex-col gap-1.5 ml-3.5 pl-3 border-l-2 border-base-800">
                        {mesesOrdenados.map((mes) => {
                          const itens = mesesDoAno.get(mes)!
                          const total = itens.reduce((s, n) => s + n.valor, 0)
                          const pendentes = itens.filter((n) => n.transactionIds.length === 0).length
                          const mesEstaAberto = mesAberto(mes)
                          return (
                            <div key={mes} className="flex flex-col gap-1.5">
                              <button
                                onClick={() => toggleMes(mes)}
                                className="flex items-center gap-2 bg-base-850 border border-base-800 rounded-lg px-3 py-2 text-left hover:bg-base-800 transition"
                              >
                                <ChevronRight className={`w-3 h-3 text-base-500 shrink-0 transition-transform ${mesEstaAberto ? 'rotate-90' : ''}`} />
                                <span className="text-[12.5px] font-bold text-base-100 capitalize">
                                  {new Date(mes + '-01T12:00:00').toLocaleDateString('pt-BR', { month: 'long' })}
                                </span>
                                <span className="text-[10.5px] text-base-500">{itens.length} nota{itens.length > 1 ? 's' : ''}</span>
                                <span className="ml-auto flex items-center gap-2">
                                  {pendentes > 0 && (
                                    <span className="text-[9.5px] font-bold uppercase tracking-wide rounded-full px-1.5 py-0.5 bg-warning-500/12 border border-warning-500/30 text-warning-400">
                                      {pendentes} sem vínculo
                                    </span>
                                  )}
                                  <span className="font-mono text-[12px] font-bold text-base-300">{formatBRL(total)}</span>
                                </span>
                              </button>

                              {mesEstaAberto && (
                                <div className="flex flex-col gap-1.5">
                                  {itens.map((n) => {
                                    const vinculos = n.transactionIds
                                      .map((id) => transactions.find((t) => t.id === id))
                                      .filter((t): t is Transaction => !!t)
                                    const totalVinculado = vinculos.reduce((s, t) => s + t.value, 0)
                                    return (
                                      <div key={n.id} className="flex items-center gap-3 bg-base-850/60 rounded-lg px-3 py-2 flex-wrap sm:flex-nowrap">
                                        <div className="flex-1 min-w-0">
                                          <p className="text-[13px] text-base-200 truncate">{n.numero ?? <span className="italic text-base-500">sem número</span>} — {clientName(n.clientId)}</p>
                                          <p className="text-[10.5px] text-base-500">{new Date(n.dataEmissao + 'T12:00:00').toLocaleDateString('pt-BR')}</p>
                                        </div>
                                        <span className="font-mono text-[13px] font-bold text-base-200 shrink-0">{formatBRL(n.valor)}</span>
                                        <button
                                          onClick={() => setVinculando(n)}
                                          className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition max-w-[230px] shrink-0 ${
                                            vinculos.length === 0
                                              ? 'bg-warning-500/12 border-warning-500/30 text-warning-400'
                                              : vinculos.length === 1
                                                ? 'bg-positive-500/12 border-positive-500/30 text-positive-400'
                                                : 'bg-accent-500/12 border-accent-500/30 text-accent-300'
                                          }`}
                                        >
                                          {vinculos.length === 0 && <><Link2 className="w-3.5 h-3.5 shrink-0" /><span>Vincular recebimento</span></>}
                                          {vinculos.length === 1 && (
                                            <>
                                              <Check className="w-3.5 h-3.5 shrink-0" />
                                              <span className="truncate text-left">
                                                {new Date(vinculos[0].dueDate + 'T12:00:00').toLocaleDateString('pt-BR')} · {clientName(vinculos[0].clientId)}
                                              </span>
                                            </>
                                          )}
                                          {vinculos.length > 1 && (
                                            <>
                                              <Check className="w-3.5 h-3.5 shrink-0" />
                                              <span className="truncate text-left">{vinculos.length} vinculados · {formatBRL(totalVinculado)}</span>
                                            </>
                                          )}
                                        </button>
                                        <button onClick={() => abrirEdicao(n)} className="p-1.5 text-base-400 hover:text-accent-400 hover:bg-base-800 rounded transition shrink-0">
                                          <Pencil className="w-3.5 h-3.5" />
                                        </button>
                                        <button onClick={() => setDeleting(n)} className="p-1.5 text-base-400 hover:text-negative-400 hover:bg-base-800 rounded transition shrink-0">
                                          <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                      </div>
                                    )
                                  })}
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {(notasSemVinculo.length > 0 || recebimentosSemNota.length > 0) && (
        <div className="border-t border-base-800 pt-3">
          <div className="flex items-center gap-2 mb-2">
            <Link2 className="w-3.5 h-3.5 text-warning-400" />
            <h4 className="text-[12.5px] font-bold text-base-200">Relatório de Divergência</h4>
          </div>
          {notasSemVinculo.length > 0 && (
            <p className="text-[11.5px] text-warning-400 mb-1">
              {notasSemVinculo.length} nota(s) fiscal(is) sem recebimento vinculado.
            </p>
          )}
          {recebimentosSemNota.length > 0 && (
            <p className="text-[11.5px] text-warning-400">
              {recebimentosSemNota.length} recebimento(s) pago(s) sem nota fiscal registrada.
            </p>
          )}
        </div>
      )}

      <ConfirmDialog
        open={!!deleting}
        title="Excluir registro de nota fiscal?"
        description="Isso remove só o registro de conferência — não afeta a nota emitida de verdade no portal da prefeitura."
        confirmLabel="Excluir"
        danger
        onCancel={() => setDeleting(null)}
        onConfirm={() => { if (deleting) deleteNotaFiscal.mutate(deleting.id, { onSuccess: () => setDeleting(null) }) }}
        isLoading={deleteNotaFiscal.isPending}
      />

      {vinculando && (
        <VincularModal
          nota={vinculando}
          notasFiscais={notasFiscais}
          recebiveis={recebiveisDisponiveis}
          clientName={clientName}
          onClose={() => setVinculando(null)}
          onConfirm={(transactionIds) => {
            vincularTransacoes.mutate({ notaId: vinculando.id, transactionIds })
            setVinculando(null)
          }}
        />
      )}
    </Card>
  )
}

// Troca o <select> nativo (que ficava ilegível com dezenas de "Mensalidade
// Assessoria — R$ 1.621,00" iguais) por um modal com busca e checkboxes:
// mostra data, cliente, descrição e status completos, escopa por padrão na
// competência da nota (o ano todo tem centenas de recebimentos), permite
// marcar vários recebimentos de uma vez (ex: 6 mensalidades consolidadas
// numa nota só) e esconde recebimentos já vinculados a outra nota.
function VincularModal({
  nota, notasFiscais, recebiveis, clientName, onClose, onConfirm,
}: {
  nota: NotaFiscalEmitida
  notasFiscais: NotaFiscalEmitida[]
  recebiveis: Transaction[]
  clientName: (id: string | null) => string
  onClose: () => void
  onConfirm: (transactionIds: string[]) => void
}) {
  const [query, setQuery] = useState('')
  const [escopoTodasDatas, setEscopoTodasDatas] = useState(false)
  const [mostrarVinculadas, setMostrarVinculadas] = useState(false)
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set(nota.transactionIds))

  const vinculadaAOutra = (txId: string) => notasFiscais.find((n) => n.id !== nota.id && n.transactionIds.includes(txId))

  const toggleSelecionado = (txId: string) => setSelecionados((atual) => {
    const proximo = new Set(atual)
    if (proximo.has(txId)) proximo.delete(txId); else proximo.add(txId)
    return proximo
  })

  const candidatos = useMemo(() => {
    let lista = recebiveis
    if (!escopoTodasDatas) lista = lista.filter((t) => t.dueDate.slice(0, 7) === nota.competencia)
    const termo = query.trim().toLowerCase()
    if (termo) {
      lista = lista.filter(
        (t) =>
          t.description.toLowerCase().includes(termo) ||
          clientName(t.clientId).toLowerCase().includes(termo) ||
          new Date(t.dueDate + 'T12:00:00').toLocaleDateString('pt-BR').includes(termo) ||
          String(t.value).includes(termo.replace(/\D/g, ''))
      )
    }
    if (!mostrarVinculadas) lista = lista.filter((t) => selecionados.has(t.id) || !vinculadaAOutra(t.id))
    // Todo selecionado continua aparecendo mesmo fora do escopo/busca atual —
    // senão ele "some" da lista e parece que foi desmarcado.
    const idsNaLista = new Set(lista.map((t) => t.id))
    const faltando = recebiveis.filter((t) => selecionados.has(t.id) && !idsNaLista.has(t.id))
    if (faltando.length > 0) lista = [...faltando, ...lista]
    return lista
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recebiveis, escopoTodasDatas, query, nota, mostrarVinculadas, notasFiscais, selecionados])

  const grupos = useMemo(() => {
    const porMes = new Map<string, Transaction[]>()
    candidatos.forEach((t) => {
      const chave = t.dueDate.slice(0, 7)
      if (!porMes.has(chave)) porMes.set(chave, [])
      porMes.get(chave)!.push(t)
    })
    return Array.from(porMes.entries()).sort((a, b) => b[0].localeCompare(a[0]))
  }, [candidatos])

  const hiddenCount = useMemo(() => {
    let lista = recebiveis
    if (!escopoTodasDatas) lista = lista.filter((t) => t.dueDate.slice(0, 7) === nota.competencia)
    const termo = query.trim().toLowerCase()
    if (termo) {
      lista = lista.filter(
        (t) =>
          t.description.toLowerCase().includes(termo) ||
          clientName(t.clientId).toLowerCase().includes(termo) ||
          new Date(t.dueDate + 'T12:00:00').toLocaleDateString('pt-BR').includes(termo)
      )
    }
    return lista.filter((t) => !selecionados.has(t.id) && vinculadaAOutra(t.id)).length
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recebiveis, escopoTodasDatas, query, nota, selecionados])

  const totalSelecionado = recebiveis.filter((t) => selecionados.has(t.id)).reduce((s, t) => s + t.value, 0)
  const diff = totalSelecionado - nota.valor

  const renderCandidato = (t: Transaction) => {
    const checked = selecionados.has(t.id)
    const outra = vinculadaAOutra(t.id)
    const bloqueado = !!outra && !checked
    return (
      <label
        key={t.id}
        className={`flex items-center gap-3 rounded-lg px-3 py-2.5 transition ${
          bloqueado
            ? 'opacity-40 cursor-not-allowed'
            : checked
              ? 'bg-accent-500/10 border border-accent-500/30 hover:bg-accent-500/15 cursor-pointer'
              : 'hover:bg-base-850 border border-transparent cursor-pointer'
        }`}
      >
        <input type="checkbox" className="sr-only" checked={checked} disabled={bloqueado} onChange={() => toggleSelecionado(t.id)} />
        <span className={`w-4 h-4 rounded border shrink-0 flex items-center justify-center ${checked ? 'bg-accent-500 border-accent-500' : 'border-base-600'}`}>
          {checked && <Check className="w-3 h-3 text-base-950" />}
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 text-[12.5px] text-base-200">
            <span className="truncate">{t.description} — {clientName(t.clientId)}</span>
          </div>
          <div className="flex items-center gap-2 flex-wrap mt-0.5">
            <span className="font-mono text-[10.5px] text-base-500">{new Date(t.dueDate + 'T12:00:00').toLocaleDateString('pt-BR')}</span>
            <StatusBadge status={t.status} />
            {outra && !checked && (
              <span className="text-[9.5px] font-bold uppercase tracking-wide bg-base-700 text-base-400 rounded px-1.5 py-px">
                Vinculado à {outra.numero ?? 'outra nota'}
              </span>
            )}
          </div>
        </div>
        <span className="font-mono text-[13px] font-bold text-base-200 shrink-0">{formatBRL(t.value)}</span>
      </label>
    )
  }

  return (
    <Modal open onClose={onClose} title="Vincular recebimentos" maxWidth="max-w-xl">
      <div className="flex flex-col gap-3 -mt-1">
        <p className="text-[11.5px] text-base-500">
          Nota <span className="font-semibold text-base-300">{nota.numero ?? 'sem número'}</span> · {clientName(nota.clientId)} ·{' '}
          <span className="font-mono">{formatBRL(nota.valor)}</span> · emitida {new Date(nota.dataEmissao + 'T12:00:00').toLocaleDateString('pt-BR')}
        </p>

        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-base-500" />
          <Input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar por descrição, cliente, valor ou data..." className="pl-8 w-full" />
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => setEscopoTodasDatas(false)}
            className={`text-[11px] font-semibold rounded-full px-3 py-1.5 border transition ${
              !escopoTodasDatas ? 'bg-accent-500/12 border-accent-500/30 text-accent-300' : 'bg-base-850 border-base-700 text-base-400'
            }`}
          >
            Competência de {new Date(nota.competencia + '-01T12:00:00').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}
          </button>
          <button
            onClick={() => setEscopoTodasDatas(true)}
            className={`text-[11px] font-semibold rounded-full px-3 py-1.5 border transition ${
              escopoTodasDatas ? 'bg-accent-500/12 border-accent-500/30 text-accent-300' : 'bg-base-850 border-base-700 text-base-400'
            }`}
          >
            Todas as datas
          </button>
        </div>

        <div className="max-h-[42vh] overflow-y-auto -mx-2 px-2">
          {candidatos.length === 0 ? (
            <p className="text-center text-[12px] text-base-500 py-8">
              Nenhum recebimento encontrado nesse escopo.
              <br />
              Tente "Todas as datas" ou ajuste a busca.
            </p>
          ) : (
            <div className="flex flex-col gap-1">
              {grupos.map(([mes, itens]) => (
                <div key={mes}>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-base-500 px-1 pt-2.5 pb-1">
                    {new Date(mes + '-01T12:00:00').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}
                  </p>
                  {itens.map((t) => renderCandidato(t))}
                </div>
              ))}
            </div>
          )}
          {!mostrarVinculadas && hiddenCount > 0 && (
            <div className="text-center pt-2">
              <button onClick={() => setMostrarVinculadas(true)} className="text-[11px] font-semibold text-accent-400 hover:text-accent-300">
                Mostrar {hiddenCount} já vinculado(s) a outras notas
              </button>
            </div>
          )}
        </div>

        <div className="-mx-6 -mb-6 px-6 py-4 bg-base-925 border-t border-base-800 flex flex-col gap-2 sticky bottom-0">
          <div className="flex justify-between items-center text-[12px]">
            <span className="text-base-400">{selecionados.size} recebimento{selecionados.size === 1 ? '' : 's'} selecionado{selecionados.size === 1 ? '' : 's'}</span>
            <span className="font-mono font-bold text-base-100">{formatBRL(totalSelecionado)}</span>
          </div>
          {selecionados.size > 0 && (
            <div className={`text-center text-[11px] font-bold rounded-full py-1 ${Math.abs(diff) < 0.02 ? 'bg-positive-500/10 text-positive-400' : 'bg-warning-500/10 text-warning-400'}`}>
              {Math.abs(diff) < 0.02 ? 'Confere com o valor da nota' : `Diferença: ${formatBRL(diff)}`}
            </div>
          )}
          <div className="flex gap-2">
            <Button variant="secondary" className="flex-1 justify-center" onClick={onClose}>Cancelar</Button>
            <Button className="flex-1 justify-center" onClick={() => onConfirm(Array.from(selecionados))}>Confirmar vínculos</Button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
