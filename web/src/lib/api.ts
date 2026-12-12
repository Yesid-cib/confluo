import { getLang } from './i18n'
import { serverErrorsEs } from './server-errors'

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}

/** Server messages are English; Spanish speakers see them translated when a translation exists. */
export const serverText = (message: string) => (getLang() === 'es' ? serverErrorsEs[message] ?? message : message)

/**
 * Sensitive actions answer REAUTH_REQUIRED when the sign-in is not recent. The app registers a
 * handler that asks the person to confirm who they are; the action is then repeated once.
 */
let reauthHandler: (() => Promise<boolean>) | null = null
let reauthInFlight: Promise<boolean> | null = null
export function setReauthHandler(fn: (() => Promise<boolean>) | null) { reauthHandler = fn }

async function request<T>(method: string, url: string, body?: unknown, retried = false): Promise<T> {
  const headers: Record<string, string> = { 'x-confluo': '1' }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(`/api${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' })
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null
  if (!res.ok) {
    if (res.status === 403 && data?.code === 'REAUTH_REQUIRED' && reauthHandler && !retried) {
      reauthInFlight ??= reauthHandler().finally(() => { reauthInFlight = null })
      if (await reauthInFlight) return request<T>(method, url, body, true)
    }
    if (res.status === 401 && !url.startsWith('/auth') && !url.startsWith('/public')) window.dispatchEvent(new Event('confluo:unauthorized'))
    const message: string = data?.message ?? res.statusText
    throw new ApiError(res.status, data?.code ?? 'ERROR', serverText(message))
  }
  return data as T
}

export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body: unknown = {}) => request<T>('POST', url, body),
  put: <T>(url: string, body: unknown) => request<T>('PUT', url, body),
  patch: <T>(url: string, body: unknown) => request<T>('PATCH', url, body),
  del: <T>(url: string) => request<T>('DELETE', url),
}

export function qs(params: Record<string, string | number | null | undefined | boolean>) {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '' && v !== false) p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ''
}

export const contentUrl = (id: string, download = false) => `/api/files/${id}/content${download ? '?download=1' : ''}`

export function triggerDownload(url: string) {
  const a = document.createElement('a')
  a.href = url
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
}
