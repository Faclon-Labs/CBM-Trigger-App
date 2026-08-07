import { createContext, useContext } from 'react'

export type AuthStatus = 'bootstrapping' | 'authenticated' | 'unauthenticated'

export interface AuthState {
  status: AuthStatus
  /** Set when SSO exchange (or another auth path) failed with a reason worth showing. */
  error: string | null
  signOut: () => void
}

export const AuthContext = createContext<AuthState | null>(null)

export function useAuth(): AuthState {
  const value = useContext(AuthContext)
  if (!value) {
    throw new Error('useAuth must be used inside <AuthProvider>')
  }
  return value
}
