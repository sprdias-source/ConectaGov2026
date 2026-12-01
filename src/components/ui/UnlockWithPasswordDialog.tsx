import { useEffect, useState, type FormEvent } from 'react'
import { Lock, Loader2, Eye, EyeOff } from 'lucide-react'
import Modal from './Modal'
import { Field, Input, Button } from './FormControls'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../hooks/useAuth'
import { isWrongPasswordError } from '../../lib/authErrors'
import { lerTentativas, gravarTentativas, limparTentativas } from '../../lib/passwordLockout'

interface UnlockWithPasswordDialogProps {
  open: boolean
  entityLabel: string
  // ID real da entidade (ex: bidding.id) — o contador de tentativas é
  // chaveado por isso, não pelo entityLabel (texto livre editável pelo
  // usuário, ver passwordLockout.ts pra por que isso importa).
  entityId: string
  onCancel: () => void
  onUnlocked: () => void
}

/**
 * Desbloqueio de edição protegido por senha — usado quando uma licitação já
 * está "Ganhou" + "Adjudicada e Homologada" (ver lib/biddingLock.ts), pra
 * evitar alteração acidental de dados já definitivos. Mesmo padrão de
 * reautenticação e bloqueio após 5 tentativas do DeleteWithPasswordDialog,
 * mas desbloqueia em vez de excluir.
 */
export default function UnlockWithPasswordDialog({
  open, entityLabel, entityId, onCancel, onUnlocked,
}: UnlockWithPasswordDialogProps) {
  const { user } = useAuth()
  const [password, setPassword] = useState('')
  const [mostrarSenha, setMostrarSenha] = useState(false)
  const [checking, setChecking] = useState(false)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [failedAttempts, setFailedAttempts] = useState(0)
  const [sendingReset, setSendingReset] = useState(false)
  const [resetInfo, setResetInfo] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelado = false
    lerTentativas('bidding_unlock', entityId).then((n) => {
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
      // conta como tentativa falha. Qualquer outro erro (rede instável,
      // rate limit, 500 do Supabase) não incrementa o contador — sem essa
      // distinção, uma internet ruim podia bloquear o usuário por 5
      // minutos mesmo digitando a senha certa.
      if (!isWrongPasswordError(authError.message)) {
        setPasswordError('Não foi possível verificar sua senha agora (falha de conexão). Tente novamente.')
        return
      }
      const novaContagem = failedAttempts + 1
      setFailedAttempts(novaContagem)
      await gravarTentativas('bidding_unlock', entityId, novaContagem)
      setPasswordError(
        failedAttempts >= 4
          ? 'Muitas tentativas incorretas. Cancele e tente novamente em alguns minutos.'
          : 'Senha incorreta. Confirme sua senha de login para continuar.'
      )
      return
    }
    setPassword('')
    setFailedAttempts(0)
    await limparTentativas('bidding_unlock', entityId)
    onUnlocked()
  }

  const handleCancel = () => {
    setPassword('')
    setPasswordError(null)
    setMostrarSenha(false)
    setResetInfo(null)
    onCancel()
  }

  // Dispara o e-mail padrão do Supabase Auth de redefinição de senha —
  // mesmo fluxo da tela de login (ver LoginPage.tsx, modo 'forgot'). Não
  // precisa de senha atual nem fecha este modal: o usuário troca a senha
  // pelo link do e-mail e volta aqui pra digitar a nova.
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
    <Modal open={open} onClose={handleCancel} title="Desbloquear edição" maxWidth="max-w-md">
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <div className="flex items-start gap-3 bg-accent-500/10 border border-accent-500/30 rounded-lg p-3">
          <Lock className="w-5 h-5 text-accent-400 shrink-0 mt-0.5" />
          <div>
            <p className="text-[13px] font-semibold text-accent-300">{entityLabel} está bloqueada para edição.</p>
            <p className="text-[12px] text-base-400 mt-1">
              Esta licitação já está <strong>Ganhou</strong> e na etapa <strong>Adjudicada e Homologada</strong> — os dados são considerados definitivos. Confirme sua senha de login para editar mesmo assim.
            </p>
          </div>
        </div>

        <Field label="Confirme sua senha de login para desbloquear" required>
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

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="secondary" onClick={handleCancel}>Cancelar</Button>
          <Button type="submit" disabled={checking || !password || isLockedOut}>
            {checking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Desbloquear'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
