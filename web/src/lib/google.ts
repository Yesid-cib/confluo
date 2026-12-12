import { api, type ApiError } from './api'

export interface GoogleResult { status: 'done' | 'error' | 'cancelled'; mfa?: boolean; email?: string; accountId?: string | null; limited?: boolean; reauth?: boolean; error?: string }

/**
 * "Entrar con Google" / "Conectar Google Drive" on the device that runs Confluo (no Google Cloud
 * project: the server uses rclone). Must be called straight from a click, so the browser allows the
 * Google window. `onWaiting` gets the sign-in address in case the window was blocked anyway.
 */
export function googleOnDevice(flow: 'login' | 'connect' | 'reauth', opts: { onWaiting?: (url: string, cancel: () => void) => void; signal?: { cancelled: boolean } } = {}): Promise<GoogleResult> {
  // Open the window now (inside the click); it is pointed at Google once the server is ready.
  const win = window.open('', '_blank')
  if (win) {
    try { win.opener = null } catch { /* ignore */ }
    win.document.title = 'Google'
    win.document.body.style.cssText = 'font: 15px system-ui; color: #666; display: grid; place-items: center; height: 90vh'
    win.document.body.textContent = '…'
  }
  const state = opts.signal ?? { cancelled: false }
  return (async (): Promise<GoogleResult> => {
    let id: string
    try {
      const r = await api.post<{ id: string; url: string }>('/google-local/start', { flow })
      id = r.id
      if (win && !win.closed) win.location.href = r.url
      opts.onWaiting?.(r.url, () => { state.cancelled = true })
    } catch (e) {
      win?.close()
      throw e as ApiError
    }
    const deadline = Date.now() + 5 * 60_000
    try {
      while (Date.now() < deadline) {
        await new Promise((res) => setTimeout(res, 1000))
        if (state.cancelled) {
          await api.post(`/google-local/${id}/cancel`).catch(() => undefined)
          return { status: 'cancelled' }
        }
        const s = await api.get<Omit<GoogleResult, 'status'> & { status: 'waiting' | GoogleResult['status'] }>(`/google-local/${id}`)
        if (s.status !== 'waiting') return s as GoogleResult
      }
      await api.post(`/google-local/${id}/cancel`).catch(() => undefined)
      return { status: 'error', error: 'expired' }
    } finally {
      try { win?.close() } catch { /* ignore */ }
    }
  })()
}

/** Readable text for the ways a Google sign-in can end badly (codes from the server). */
export function googleErrorText(t: (s: string, v?: Record<string, string | number>) => string, code: string, max = 4) {
  switch (code) {
    case 'account_exists': return t('Ya existe una cuenta con ese correo. Entra con tu contraseña.')
    case 'email_unverified': return t('Google no ha verificado ese correo, así que no se puede usar para entrar.')
    case 'pending': return t('Tu cuenta está esperando la aprobación de un administrador.')
    case 'disabled': return t('Esta cuenta está desactivada.')
    case 'registration_closed': return t('El registro está cerrado en este servidor')
    case 'google_in_use': return t('Esa cuenta de Google ya está enlazada a otro usuario de Confluo.')
    case 'google_limit': case 'GOOGLE_LIMIT': return t('Ya tienes {n} cuentas de Google enlazadas, que es el máximo.', { n: max })
    case 'userinfo': return t('Google no dijo qué cuenta inició sesión. Inténtalo de nuevo.')
    case 'expired': return t('El inicio de sesión con Google caducó. Inténtalo de nuevo.')
    case 'drive_scope_missing': return t('Google no dio permiso para usar Drive. Vuelve a intentarlo y marca la casilla de Google Drive.')
    case 'access_denied': return t('Cancelaste el acceso en Google.')
    case 'setup_code': return t('Escribe el código de configuración correcto para crear la primera cuenta.')
    case 'reauth': return t('Por seguridad, confirma que eres tú y vuelve a intentarlo.')
    case 'reauth_other_account': return t('Esa no es la cuenta de Google con la que entras en Confluo.')
    case 'too_many': return t('Demasiados intentos. Espera unos minutos.')
    default: return t('No se pudo iniciar sesión con Google ({e})', { e: code })
  }
}
