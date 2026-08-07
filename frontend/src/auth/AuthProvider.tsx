import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AuthContext, type AuthStatus } from './authContext'
import { capturedSSOToken, validateSSOToken } from './sso'
import { clearStoredToken, getStoredToken, setStoredToken } from './token'
import { registerUnauthorizedHandler } from '../services/iosense/api'
import { DEV_BEARER_TOKEN } from '../services/iosense/config'

/**
 * Bootstrap order: SSO ?token= exchange → stored token → dev token from
 * .env → unauthenticated.
 *
 * StrictMode note: the effect body is guarded by a ref ONLY. Do NOT add a
 * `cancelled` flag in the effect cleanup — StrictMode tears down the first
 * effect pass immediately, and a cleanup flag makes the only in-flight SSO
 * exchange (single-use token!) discard its own successful result. Letting
 * the bootstrap complete after unmount is safe in React 18+.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('bootstrapping')
  const [error, setError] = useState<string | null>(null)
  const bootstrapped = useRef(false)

  useEffect(() => {
    registerUnauthorizedHandler(() => {
      clearStoredToken()
      setStatus('unauthenticated')
      setError('Session expired. Please sign in again from the IOsense portal.')
    })
  }, [])

  useEffect(() => {
    if (bootstrapped.current) return
    bootstrapped.current = true

    async function bootstrap() {
      if (capturedSSOToken) {
        try {
          const token = await validateSSOToken(capturedSSOToken)
          setStoredToken(token)
          setStatus('authenticated')
          return
        } catch {
          setError(
            'SSO sign-in failed (the link may have expired). Open the app again from the IOsense portal.',
          )
        }
      }

      if (getStoredToken()) {
        setStatus('authenticated')
        return
      }

      if (DEV_BEARER_TOKEN) {
        setStoredToken(DEV_BEARER_TOKEN)
        setStatus('authenticated')
        return
      }

      setStatus('unauthenticated')
    }

    void bootstrap()
  }, [])

  const value = useMemo(
    () => ({
      status,
      error,
      signOut: () => {
        clearStoredToken()
        setStatus('unauthenticated')
        setError(null)
      },
    }),
    [status, error],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
