/**
 * Platform connection constants. In dev the base URL points at the Vite
 * proxy (see vite.config.ts) so the browser never hits CORS; in prod the
 * app is served from the platform and talks to it directly.
 */
export const IOSENSE_BASE_URL = import.meta.env.DEV
  ? '/iosense-api'
  : 'https://connector.iosense.io/api'

export const IOSENSE_ORGANISATION = 'https://iosense.io'

/**
 * Dev-only fallback token from .env. Must include the "Bearer " prefix
 * exactly as the platform issues it. Empty string when unset.
 */
export const DEV_BEARER_TOKEN: string = import.meta.env.VITE_DEV_BEARER_TOKEN ?? ''
