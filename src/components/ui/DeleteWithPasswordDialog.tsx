import { useEffect, useState, type FormEvent } from 'react'
import { AlertTriangle, Loader2, Eye, EyeOff } from 'lucide-react'
import Modal from './Modal'
import { Field, Input, Button } from './FormControls'
import ErrorAlert from './ErrorAlert'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../hooks/useAuth'
import { isWrongPasswordError } from '../../lib/authErrors'
import { lerTentativas, gravarTentativas, limparTentativas } from '../../lib/passwordLockout'

interface DeleteWithPasswordDialogProps {
  open: boolean
  title: string
  entityLabel: string
  // ID real da entidade sendo excluída (ex: client.id) — o contador de
  // tentativas é chaveado por isso, não por título+entityLabel (texto
  // livre editável pelo usuário, ver lib/passwordLockout.ts).
  entityId: string
  financialWarning?: string
  onCancel: () => void
  onConfirm: () => void
  isLoading?: boolean
  error?: unknown
}

/**
 * Confirmação de exclusão definitiva, protegida por senha. Usado para
 * ações destrutivas que apagam histórico financeiro real (cliente,
 * licitação, empenho) — diferente do ConfirmDialog comum, que serve para
 * exclusões sem esse risco (ex: conta sem movimento, categoria).
 *
 * A senha é validada re-autenticando o próprio usuário contra o Supabase
 * Auth (signInWithPassword), sem expor nem armazenar a senha em lugar
 * nenhum além da chamada de rede direta ao Supabase.
 */
export default function DeleteWithPasswordDialog({
  open, title, entityLabel, entityId, financialWarning, onCancel, onConfirm, isLoading, error,
}: DeleteWithPasswordDialogProps) {
  const { user } = useAuth()
  const [password, setPassword] = useState('')
  const [mostrarSenha, setMostrarSenha] = useState(false)
  const [checking, setChecking] = useState(false)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [failedAttempts, setFailedAttempts] = useState(0)
  const [sendingReset, setSendingReset] = useState(false)
  const [resetInfo, setResetInfo] = useState<string | null>(null)

  // Toda vez que o modal abre, recarrega do banco o contador de tentativas
  // dessa MESMA exclusão (mesmo entityId) — é isso que faz o "bloqueio"
  // sobreviver a fechar/reabrir o modal e até a fechar a aba.
  useEffect(() => {
    if (!open) return
    let cancelado = false
    lerTentativas('delete_confirmation', entityId).then((n) => {
      if (!cancelado) setFailedAttempts(n)
    })
    return () => { cancelado = true }
  }, [open, entityId])

  if (!open) return null

  const isLockedOut = failedAttempts >= 5

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!user?.email || isLockedOut) return
    setChecking(true)
    setPasswordError(null)

    const { error: authError } = await supabase.auth.signInWithPassword({
      email: user.email,
      password,
    })

    setChecking(false)
    if (authError) {
      // CORREÇÃO DE BUG (achado da auditoria): só senha de verdade errada
      // conta como tentativa falha — outros erros (rede, rate limit, 500
      // do Supabase) não incrementam o contador nem arriscam bloquear o
      // usuário por 5 minutos com a senha certa.
      if (!isWrongPasswordError(authError.message)) {
        setPasswordError('Não foi possível verificar sua senha agora (falha de conexão). Tente novamente.')
        return
      }
      const novaContagem = failedAttempts + 1
      setFailedAttempts(novaContagem)
      await gravarTentativas('delete_confirmation', entityId, novaContagem)
      setPasswordError(
        failedAttempts >= 4
          ? 'Muitas tentativas incorretas. Cancele e tente novamente em alguns minutos.'
          : 'Senha incorreta. Confirme sua senha de login para continuar.'
      )
      return
    }
    setPassword('')
    setFailedAttempts(0)
    await limparTentativas('delete_confirmation', entityId)
    onConfirm()
  }

  const handleCancel = () => {
    setPassword('')
    setPasswordError(null)
    setMostrarSenha(false)
    setResetInfo(null)
    // Propositalmente NÃO zera failedAttempts aqui — é exatamente isso que
    // tornava o "bloqueio" cosmético (cancelar e reabrir resetava a
    // contagem). O contador só é limpo quando a senha é aceita
    // (handleSubmit) ou quando expira sozinho após alguns minutos
    // (lerTentativas).
    onCancel()
  }

  // Dispara o e-mail padrão do Supabase Auth de redefinição de senha —
  // mesmo fluxo da tela de login (ver LoginPage.tsx, modo 'forgot') e do
  // UnlockWithPasswordDialog. Não fecha este modal: o usuário troca a
  // senha pelo link do e-mail e volta aqui pra confirmar a exclusão.
  const handleForgotPassword = async () => {
    if (!user?.email || sendingReset) return
    setSendingReset(true)
    setResetInfo(null)
    const { error } = await supabase.auth.resetPasswordForEmail(user.email, {
      redirectTo: window.location.origin,
    })
    setSendingReset(false)
    setResetInfo(
      error
        ? 'Não foi possível enviar o e-mail de recuperação. Tente novamente em alguns instantes.'
        : 'Enviamos um link de redefinição de senha para seu e-mail.'
    )
  }

  return (
    <Modal open={open} onClose={handleCancel} title={title} maxWidth="max-w-md">
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <div className="flex items-start gap-3 bg-negative-500/10 border border-negative-500/30 rounded-lg p-3">
          <AlertTriangle className="w-5 h-5 text-negative-400 shrink-0 mt-0.5" />
          <div>
            <p className="text-[13px] font-semibold text-negative-300">
              Esta ação é definitiva e não pode ser desfeita.
            </p>
            <p className="text-[12px] text-base-400 mt-1">
              {entityLabel} será excluído(a) permanentemente.
              {financialWarning && <> <strong className="text-negative-300">{financialWarning}</strong></>}
            </p>
          </div>
        </div>

        <p className="text-[13px] text-base-300">
          Se preferir manter o histórico, você pode <strong>inativar</strong> em vez de excluir — o registro deixa de aparecer no dia a dia, mas nada é perdido.
        </p>

        <Field label="Confirme sua senha de login para excluir" required>
          <div className="relative">
            <Input
              type={mostrarSenha ? 'text' : 'password'}
              required
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="pr-10"
            />
            <button
              type="button"
              onClick={() => setMostrarSenha((m) => !m)}
              aria-label={mostrarSenha ? 'Ocultar senha' : 'Mostrar senha'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-base-500 hover:text-base-200 transition"
            >
              {mostrarSenha ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </Field>

        <button
          type="button"
          onClick={handleForgotPassword}
          disabled={sendingReset}
          className="text-[11.5px] font-semibold text-accent-400 hover:text-accent-300 transition self-start disabled:opacity-50"
        >
          {sendingReset ? 'Enviando...' : 'Esqueci minha senha'}
        </button>

        {resetInfo && (
          <p className="text-[12px] text-base-400">{resetInfo}</p>
        )}

        {passwordError && (
          <p className="text-[12px] text-negative-400">{passwordError}</p>
        )}
        <ErrorAlert error={error} />

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="secondary" onClick={handleCancel}>Cancelar</Button>
          <Button type="submit" variant="danger" disabled={checking || isLoading || !password || isLockedOut}>
            {checking || isLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Excluir definitivamente'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
