// Usado pelos modais protegidos por senha (UnlockWithPasswordDialog,
// DeleteWithPasswordDialog) pra distinguir "senha realmente errada" (conta
// como tentativa falha, pro bloqueio de 5 tentativas) de qualquer outro
// erro — rede instável, rate limit, 500 do Supabase. CORREÇÃO DE BUG
// (achado da auditoria): antes, QUALQUER erro do signInWithPassword
// incrementava o contador de tentativas, então uma falha de rede podia
// bloquear o usuário por 5 minutos mesmo com a senha certa.
//
// Vive num arquivo próprio (em vez de dentro de useAuth.tsx) porque esse é
// um arquivo de componente React — uma segunda função exportada ali dispara
// o aviso de fast-refresh do ESLint (react-refresh/only-export-components).
export function isWrongPasswordError(message: string): boolean {
  return message === 'Invalid login credentials'
}
