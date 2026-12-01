import type { ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { useAuth } from '../../hooks/useAuth'
import LoginPage from '../../pages/auth/LoginPage'
import UpdatePasswordPage from '../../pages/auth/UpdatePasswordPage'

export default function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading, isPasswordRecovery, clearPasswordRecovery, signOut } = useAuth()

  if (loading) {
    return (
      <div className="min-h-screen bg-base-950 flex items-center justify-center">
        <Loader2 className="w-6 h-6 text-accent-400 animate-spin" />
      </div>
    )
  }

  // Prioridade máxima: se o usuário chegou aqui através do link de "esqueci
  // minha senha", mostramos a tela de definir nova senha antes de qualquer
  // outra coisa — mesmo que a sessão temporária já esteja tecnicamente
  // autenticada, abrir o sistema normal nesse momento seria confuso.
  if (isPasswordRecovery) {
    // CORREÇÃO DE BUG (achado da auditoria): se o link de recuperação já
    // expirou ou já foi usado, updateUser falha pra sempre e essa tela não
    // tinha nenhum jeito de sair — nem botão de voltar ao login, nem forma
    // de encerrar a sessão temporária de recuperação. onCancel desfaz os
    // dois estados (sessão + flag de recuperação) pra devolver o usuário
    // à tela de login normal, de onde pode pedir um novo link.
    return (
      <UpdatePasswordPage
        onDone={clearPasswordRecovery}
        onCancel={async () => {
          await signOut()
          clearPasswordRecovery()
        }}
      />
    )
  }

  if (!user) {
    return <LoginPage />
  }

  return <>{children}</>
}
