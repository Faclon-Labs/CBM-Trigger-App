import { api } from '../services/iosense/api'

/**
 * SSO exchange. Platform SSO tokens are single-use with a ~60s TTL, so the
 * ?token= query param is captured and stripped from the URL synchronously at
 * MODULE LOAD — before React renders — guaranteeing no effect (StrictMode or
 * otherwise) can ever read it twice and double-exchange.
 */
interface ValidateSSOResponse {
  success: boolean
  token: string
  organisation?: string
  userId?: string
  errors?: unknown[]
}

function captureSSOTokenFromURL(): string | null {
  const url = new URL(window.location.href)
  const token = url.searchParams.get('token')
  if (token) {
    url.searchParams.delete('token')
    window.history.replaceState({}, '', url.toString())
  }
  return token
}

/** Captured exactly once, at module load. */
export const capturedSSOToken: string | null = captureSSOTokenFromURL()

/**
 * Exchange a one-time SSO token for a Bearer JWT. Returns the token verbatim
 * (already "Bearer "-prefixed). Throws on failure — SSO tokens are one-time,
 * so callers must not retry.
 */
export async function validateSSOToken(ssoToken: string): Promise<string> {
  const response = await api.get<ValidateSSOResponse>(
    `/retrieve-sso-token/${encodeURIComponent(ssoToken)}`,
  )
  if (!response.success || !response.token) {
    throw new Error('SSO token validation failed')
  }
  return response.token
}
