/**
 * Session token storage. The platform issues JWTs already prefixed
 * "Bearer " — they are stored and sent verbatim, never concatenated.
 */
const STORAGE_KEY = 'bearer_token'

export function getStoredToken(): string | null {
  return localStorage.getItem(STORAGE_KEY)
}

export function setStoredToken(token: string): void {
  localStorage.setItem(STORAGE_KEY, token)
}

export function clearStoredToken(): void {
  localStorage.removeItem(STORAGE_KEY)
}

/** The header value IS the stored token, verbatim. */
export function toAuthorizationHeader(token: string): string {
  return token
}
