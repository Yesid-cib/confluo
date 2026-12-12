import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ShieldCheck } from 'lucide-react'
import { api, setReauthHandler } from '../lib/api'
import { useSession } from '../lib/app'
import { useI18n } from '../lib/i18n'
import { googleErrorText, googleOnDevice } from '../lib/google'
import { Field, Modal } from './ui'

/**
 * "Confirma que eres tú". Sensitive actions (API keys, two-step verification, linking a Google
 * account, administration, backups) need a recent sign-in. When the server asks for it, the request
 * waits here and is repeated as soon as the person confirms with their password, a code or Google.
 */
export function ReauthGate() {
  const { t } = useI18n()
  const { user, server, logout } = useSession()
  const [open, setOpen] = useState(false)
  const resolver = useRef<((ok: boolean) => void) | null>(null)
  const [mode, setMode] = useState<'password' | 'code'>('password')
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [gWait, setGWait] = useState<null | { url: string; cancel: () => void }>(null)

  const canPassword = !!user?.hasPassword
  const canCode = !!user?.twoFactor
  const canGoogle = !!user?.linkedGoogle && !!server?.googleLocal && !!server?.onDevice

  useEffect(() => {
    setReauthHandler(() => new Promise<boolean>((resolve) => {
      resolver.current?.(false)
      resolver.current = resolve
      setValue('')
      setError('')
      setMode(canPassword ? 'password' : 'code')
      setOpen(true)
    }))
    return () => setReauthHandler(null)
  }, [canPassword])

  const finish = (ok: boolean) => {
    gWait?.cancel()
    setOpen(false)
    resolver.current?.(ok)
    resolver.current = null
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api.post('/auth/reauth', mode === 'password' ? { password: value } : { code: value })
      finish(true)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const withGoogle = async () => {
    setError('')
    try {
      const r = await googleOnDevice('reauth', { onWaiting: (url, cancel) => setGWait({ url, cancel }) })
      if (r.status === 'done') finish(true)
      else if (r.status === 'error') setError(googleErrorText(t, r.error ?? ''))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setGWait(null)
    }
  }

  if (!open) return null
  const typed = (mode === 'password' && canPassword) || (mode === 'code' && canCode)
  return (
    <Modal title={<><ShieldCheck size={20} /> {t('Confirma que eres tú')}</>} onClose={() => finish(false)} footer={typed ? (
      <>
        <button type="button" className="btn" onClick={() => finish(false)}>{t('Cancelar')}</button>
        <button type="submit" form="reauth-form" className="btn btn-primary" disabled={busy || !value}>{busy ? t('Un momento…') : t('Confirmar')}</button>
      </>
    ) : undefined}>
      <div className="stack">
        <p className="muted small">{t('Por seguridad, esta acción necesita que confirmes que eres tú (si entraste hace más de 15 minutos).')}</p>
        {error && <div className="alert error">{error}</div>}
        {typed && (
          <form id="reauth-form" className="stack" onSubmit={submit}>
            {mode === 'password'
              ? <Field label={t('Contraseña')}><input type="password" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="current-password" required /></Field>
              : <Field label={t('Código')} hint={t('Escribe el código de 6 dígitos de tu app de autenticación, o uno de tus códigos de recuperación.')}><input className="code-input" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="one-time-code" maxLength={20} placeholder="123456" required /></Field>}
            {canPassword && canCode && (
              <button type="button" className="link small" onClick={() => { setMode(mode === 'password' ? 'code' : 'password'); setValue(''); setError('') }}>
                {mode === 'password' ? t('Usar un código de verificación') : t('Usar la contraseña')}
              </button>
            )}
          </form>
        )}
        {canGoogle && (
          <>
            {typed && <div className="or"><span>{t('o')}</span></div>}
            <button type="button" className="btn btn-google wide" disabled={!!gWait} onClick={withGoogle}>{gWait ? t('Esperando a Google…') : t('Confirmar con Google')}</button>
            {gWait && (
              <p className="small muted center">
                {t('Termina de iniciar sesión en la ventana de Google. Si no se abrió, ')}<a href={gWait.url} target="_blank" rel="noreferrer">{t('ábrela aquí')}</a>
              </p>
            )}
          </>
        )}
        {!typed && !canGoogle && (
          <>
            <p>{t('Para confirmarlo, cierra sesión y vuelve a entrar. Después repite la acción.')}</p>
            <div className="inline">
              <button type="button" className="btn" onClick={() => finish(false)}>{t('Cancelar')}</button>
              <button type="button" className="btn btn-primary" onClick={() => { finish(false); void logout() }}>{t('Cerrar sesión')}</button>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
