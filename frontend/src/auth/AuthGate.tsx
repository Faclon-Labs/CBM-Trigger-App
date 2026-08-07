import type { ReactNode } from 'react'
import { useAuth } from './authContext'

/** Nothing behind the gate renders until the session is authenticated. */
export function AuthGate({ children }: { children: ReactNode }) {
  const { status, error } = useAuth()

  if (status === 'bootstrapping') {
    return (
      <div className="auth-gate" data-testid="auth-bootstrapping">
        <p>Signing in…</p>
      </div>
    )
  }

  if (status === 'unauthenticated') {
    return (
      <div className="auth-gate" data-testid="auth-unauthenticated">
        <h1>CBM Trigger Management</h1>
        <p>
          {error ??
            'No active session. Open this app from the IOsense portal so it receives a sign-in token.'}
        </p>
      </div>
    )
  }

  return <>{children}</>
}
