import { useState, type CSSProperties, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom'
import { Cloud, HardDrive, KeyRound, Server, Share2 } from 'lucide-react'
import { api, type ApiError } from '../lib/api'
import { useSession, useToast } from '../lib/app'
import { useI18n } from '../lib/i18n'
import { Logo } from '../components/Layout'
import { Field } from '../components/ui'
import { googleErrorText, googleOnDevice } from '../lib/google'

export function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const { t, lang, setLang } = useI18n()
  const { refresh, server } = useSession()
  const [params] = useSearchParams()
  const location = useLocation()
  const [form, setForm] = useState({ name: '', email: '', password: '', setupCode: '' })
  // A fresh server: the first account (the administrator's) is created here.
  const setup = !!server?.setup
  const needCode = !!server?.setupCodeRequired
  const googleError = params.get('error')
  const [error, setError] = useState(googleError ? googleErrorText(t, googleError, server?.maxGoogleAccounts) : '')
  const [gWait, setGWait] = useState<null | { url: string; cancel: () => void }>(null)
  // Without a Google Cloud project, "Continuar con Google" works on the device that runs Confluo.
  const googleHere = !server?.googleLogin && !!server?.googleLocal && !!server?.onDevice
  const toast = useToast()
  const googleLogin = async () => {
    setError('')
    try {
      const r = await googleOnDevice('login', { onWaiting: (url, cancel) => setGWait({ url, cancel }) })
      if (r.status === 'done') { toast(t('Listo. Ya puedes cerrar la ventana de Google.')); if (r.mfa) setMfa(true); else await refresh() }
      else if (r.status === 'error') setError(googleErrorText(t, r.error ?? '', server?.maxGoogleAccounts))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setGWait(null)
    }
  }
  const [busy, setBusy] = useState(false)
  // Second step of the sign-in when the account has two-factor authentication.
  const [mfa, setMfa] = useState(params.get('mfa') === '1')
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      if (mfa) {
        await api.post('/auth/2fa/verify', { code })
        await refresh()
        return
      }
      const { setupCode, ...fields } = form
      const r = await api.post<{ mfa?: boolean; pending?: boolean }>(mode === 'login' ? '/auth/login' : '/auth/register', mode === 'register' && needCode ? { ...fields, setupCode } : fields)
      if (r?.mfa) { setMfa(true); return }
      if (r?.pending) { setPending(true); return }
      await refresh()
    } catch (err) {
      const e = err as ApiError
      setError(e.code === 'ACCOUNT_PENDING' ? t('Tu cuenta está esperando la aprobación de un administrador.')
        : e.code === 'MFA_EXPIRED' ? t('El paso de verificación caducó. Vuelve a introducir tu contraseña.')
          : e.message)
      if (e.code === 'MFA_EXPIRED') { setMfa(false); setCode('') }
    } finally {
      setBusy(false)
    }
  }
  if (setup && mode === 'login' && !mfa) return <Navigate to={`/register${location.search}`} replace />
  const googleHref = `/api/oauth/google/start?flow=login${needCode ? `&setup=${encodeURIComponent(form.setupCode)}` : ''}`
  return (
    <div className="auth">
      <div className="auth-art">
        <div className="brand big"><Logo size={40} /> Confluo</div>
        <h1>{t('Todo tu almacenamiento gratuito, en un solo lugar.')}</h1>
        <p>{t('Une cuentas de Google Drive, buckets S3, servidores WebDAV y discos locales en una sola unidad. Confluo decide dónde guardar cada archivo.')}</p>
        <div className="merge-visual" aria-hidden>
          {[[Cloud, '15 GB', '#1a73e8'], [Cloud, '15 GB', '#1a73e8'], [Server, '10 GB', '#e47911'], [HardDrive, '500 GB', '#6366f1']].map(([Icon, label, color], i) => {
            const I = Icon as typeof Cloud
            return <div key={i} className="mv-chip" style={{ animationDelay: `${i * 0.15}s`, '--c': color } as CSSProperties}><I size={18} /> {label as string}</div>
          })}
          <div className="mv-arrow">→</div>
          <div className="mv-total"><Share2 size={18} /> 540 GB</div>
        </div>
      </div>
      <div className="auth-form">
        <button className="link lang-switch" onClick={() => setLang(lang === 'es' ? 'en' : 'es')}>{lang === 'es' ? 'English' : 'Español'}</button>
        {pending ? (
          <div className="card stack">
            <h2>{t('Cuenta creada')}</h2>
            <div className="alert">{t('Un administrador tiene que aprobarla antes de que puedas entrar. Prueba de nuevo más tarde.')}</div>
            <Link className="btn wide" to="/login" onClick={() => setPending(false)}>{t('Volver a iniciar sesión')}</Link>
          </div>
        ) : (
        <form className="card stack" onSubmit={submit}>
          <h2>{mfa ? <><KeyRound size={20} /> {t('Verificación en dos pasos')}</> : mode === 'login' ? t('Iniciar sesión') : setup ? t('Configura Confluo') : t('Crear cuenta')}</h2>
          {setup && !mfa && <p className="muted small">{t('Este servidor aún no tiene cuentas. La que crees ahora será la del administrador.')}</p>}
          {error && <div className="alert error">{error}</div>}
          {needCode && !mfa && (
            <Field label={t('Código de configuración')} hint={t('Lo muestra el servidor al arrancar (también está en el archivo .setup-code de su carpeta de datos). Desde el propio equipo no hace falta.')}>
              <input className="code-input" value={form.setupCode} onChange={(e) => setForm({ ...form, setupCode: e.target.value })} required autoComplete="off" spellCheck={false} maxLength={40} placeholder="XXXX-XXXX-XXXX-XXXX" />
            </Field>
          )}
          {mfa ? (
            <>
              <p className="muted small">{t('Escribe el código de 6 dígitos de tu app de autenticación, o uno de tus códigos de recuperación.')}</p>
              <Field label={t('Código')}><input className="code-input" value={code} onChange={(e) => setCode(e.target.value)} autoFocus required autoComplete="one-time-code" inputMode="text" maxLength={20} placeholder="123456" /></Field>
              <button className="btn btn-primary wide" disabled={busy}>{busy ? t('Un momento…') : t('Verificar')}</button>
              <button type="button" className="link small" onClick={() => { setMfa(false); setCode('') }}>{t('Volver')}</button>
            </>
          ) : <>
          {(server?.googleLogin || googleHere) && (
            <>
              {server?.googleLogin
                ? <a className="btn btn-google wide" href={googleHref} onClick={(e) => { if (needCode && !form.setupCode.trim()) { e.preventDefault(); setError(t('Escribe el código de configuración correcto para crear la primera cuenta.')) } }}><GoogleG />{t('Continuar con Google')}</a>
                : <button type="button" className="btn btn-google wide" disabled={!!gWait} onClick={googleLogin}><GoogleG />{gWait ? t('Esperando a Google…') : t('Continuar con Google')}</button>}
              {gWait && (
                <p className="small muted center">
                  {t('Termina de iniciar sesión en la ventana de Google. Si no se abrió, ')}<a href={gWait.url} target="_blank" rel="noreferrer">{t('ábrela aquí')}</a>
                  {' · '}<button type="button" className="link" onClick={gWait.cancel}>{t('Cancelar')}</button>
                </p>
              )}
              {googleHere && !gWait && <p className="small muted center">{t('Tu Google Drive se conecta solo a tu almacenamiento.')}</p>}
              <div className="or"><span>{t('o con tu correo')}</span></div>
            </>
          )}
          {mode === 'register' && <Field label={t('Nombre')}><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required autoComplete="name" /></Field>}
          <Field label={t('Correo')}><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required autoComplete="email" /></Field>
          <Field label={t('Contraseña')} hint={mode === 'register' ? t('Mínimo 10 caracteres; evita contraseñas comunes o tu nombre') : undefined}>
            <input type="password" value={form.password} minLength={mode === 'register' ? 10 : undefined} onChange={(e) => setForm({ ...form, password: e.target.value })} required autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
          </Field>
          <button className="btn btn-primary wide" disabled={busy}>{busy ? t('Un momento…') : mode === 'login' ? t('Entrar') : t('Crear cuenta')}</button>
          <p className="small muted center">
            {mode === 'login'
              ? server?.registration && <>{t('¿No tienes cuenta?')} <Link to="/register">{t('Regístrate')}</Link></>
              : <>{t('¿Ya tienes cuenta?')} <Link to="/login">{t('Inicia sesión')}</Link></>}
          </p>
          {mode === 'register' && server?.registrationMode === 'approval' && <p className="small muted center">{t('Las cuentas nuevas necesitan la aprobación de un administrador.')}</p>}
          </>}
        </form>
        )}
      </div>
    </div>
  )
}

/** Google's "G" logo (drawn inline, no external requests). */
function GoogleG() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" /><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" /><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" /><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" /></svg>
  )
}
