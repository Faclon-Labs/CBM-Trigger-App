import { IOSENSE_BASE_URL, IOSENSE_ORGANISATION } from './config'
import { getStoredToken } from '../../auth/token'

/**
 * The ONE fetch wrapper for the IOsense platform. Every request in the app
 * goes through api.get/post/put/patch/delete — never call fetch directly.
 *
 * - Authorization is sent verbatim: the platform issues tokens already
 *   prefixed "Bearer ", so no concatenation happens here or anywhere.
 * - Content-Type is set only when a body exists, so GETs stay "simple"
 *   requests and skip the CORS preflight.
 * - Non-2xx responses throw ApiError; a 401 additionally invokes the
 *   registered unauthorized handler so the app can clear the session.
 */
export class ApiError extends Error {
  readonly status: number
  readonly path: string
  readonly body: unknown

  constructor(status: number, path: string, body: unknown) {
    super(`IOsense API ${status} on ${path}`)
    this.name = 'ApiError'
    this.status = status
    this.path = path
    this.body = body
  }
}

type UnauthorizedHandler = () => void

let onUnauthorized: UnauthorizedHandler | null = null

export function registerUnauthorizedHandler(handler: UnauthorizedHandler): void {
  onUnauthorized = handler
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: getStoredToken() ?? '',
    organisation: IOSENSE_ORGANISATION,
    'ngsw-bypass': 'true',
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }

  let response: Response
  try {
    response = await fetch(`${IOSENSE_BASE_URL}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  } catch (cause) {
    throw new ApiError(0, path, cause instanceof Error ? cause.message : String(cause))
  }

  let payload: unknown = null
  const text = await response.text()
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = text
    }
  }

  if (!response.ok) {
    if (response.status === 401 && onUnauthorized) {
      onUnauthorized()
    }
    throw new ApiError(response.status, path, payload)
  }

  return payload as T
}

export const api = {
  get<T>(path: string): Promise<T> {
    return request<T>('GET', path)
  },
  post<T>(path: string, body?: unknown): Promise<T> {
    return request<T>('POST', path, body)
  },
  put<T>(path: string, body?: unknown): Promise<T> {
    return request<T>('PUT', path, body)
  },
  patch<T>(path: string, body?: unknown): Promise<T> {
    return request<T>('PATCH', path, body)
  },
  delete<T>(path: string): Promise<T> {
    return request<T>('DELETE', path)
  },
}
