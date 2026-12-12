import { useEffect, useState, type FormEvent } from 'react'
import { Check, Copy, Download, KeyRound, Laptop, Lock, Shield, ShieldCheck, Trash2, UserX } from 'lucide-react'
import QRCode from 'qrcode'
import { api, triggerDownload } from '../lib/api'
import { bus, useAsync, useSession, useToast } from '../lib/app'
import { ago, bytes, date } from '../lib/format'
import { useI18n } from '../lib/i18n'
import { Field, copy } from '../components/ui'
import { ConfirmDialog } from '../components/dialogs'

export function SettingsPage() {
  const { t } = useI18n()
  const { user, server } = useSession()
  // On this computer (local mode) there are no accounts, passwords or sessions to manage.
  const local = !!server?.local
  return (
    <div className="page">
      <div className="page-head"><h1>{t('Ajustes')}</h1></div>
      {local ? <div className="grid-cards"><ThisDevice /></div> : (
        <>
          <div className="grid-cards">
            <Profile />
            <Password />
          </div>
          <TwoFactor />
          <Sessions />
        </>
      )}
      {user?.role === 'admin' && (
        <>
          {!local && <h2 className="section-title"><Shield size={18} /> {t('Administración')}</h2>}
          {!local && <GoogleConfig />}
          {!local && <Users />}
          <System local={local} />
        </>
      )}
    </div>
  )
}

function ThisDevice() {
  const { t, lang, setLang } = useI18n()
  return (
    <div className="card stack">
      <h2><Laptop size={18} /> {t('Este equipo')}</h2>
      <p className="muted small">{t('Confluo se abre sin usuario ni contraseña, y solo desde tu usuario de este equipo. Google Drive es solo una conexión para guardar y pasar archivos: no sirve para entrar.')}</p>
      <Field label={t('Idioma')}><select value={lang} onChange={(e) => setLang(e.target.value as 'es' | 'en')}><option value="es">Español</option><option value="en">English</option></select></Field>
    </div>
  )
}

function Profile() {
  const { t, lang, setLang } = useI18n()
  const { user, refresh } = useSession()
  const toast = useToast()
  const [name, setName] = useState(user?.name ?? '')
  const save = async (e: FormEvent) => {
    e.preventDefault()
    await api.patch('/auth/profile', { name })
    await refresh()
    toast(t('Perfil actualizado'))
  }
  return (
    <form className="card stack" onSubmit={save}>
      <h2>{t('Perfil')}</h2>
      <Field label={t('Nombre')}><input value={name} onChange={(e) => setName(e.target.value)} required /></Field>
      <Field label={t('Correo')}><input value={user?.email ?? ''} disabled /></Field>
      <Field label={t('Idioma')}><select value={lang} onChange={(e) => setLang(e.target.value as 'es' | 'en')}><option value="es">Español</option><option value="en">English</option></select></Field>
      <div className="inline end"><button className="btn btn-primary">{t('Guardar')}</button></div>
    </form>
  )
}

function Password() {
  const { t } = useI18n()
  const toast = useToast()
  const [f, setF] = useState({ current: '', next: '' })
  const save = async (e: FormEvent) => {
    e.preventDefault()
    try {
      await api.post('/auth/password', f)
      setF({ current: '', next: '' })
      toast(t('Contraseña cambiada. Se cerraron las demás sesiones.'))
      bus.emit()
    } catch (err) { toast((err as Error).message, 'error') }
  }
  return (
    <form className="card stack" onSubmit={save}>
      <h2>{t('Contraseña')}</h2>
      <Field label={t('Contraseña actual')} hint={t('Déjala vacía si entraste con Google y nunca creaste una')}><input type="password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} autoComplete="current-password" /></Field>
      <Field label={t('Nueva contraseña')} hint={t('Mínimo 10 caracteres; evita contraseñas comunes o tu nombre')}><input type="password" minLength={10} value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} required autoComplete="new-password" /></Field>
      <div className="inline end"><button className="btn btn-primary">{t('Cambiar')}</button></div>
    </form>
  )
}

function TwoFactor() {
  const { t } = useI18n()
  const toast = useToast()
  const { data } = useAsync(() => api.get<{ enabled: boolean; recoveryCodesLeft: number }>('/auth/2fa'), [])
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null)
  const [code, setCode] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const [disabling, setDisabling] = useState(false)
  const start = async () => {
    try {
      const r = await api.post<{ secret: string; otpauth: string }>('/auth/2fa/setup')
      setSetup({ secret: r.secret, qr: await QRCode.toDataURL(r.otpauth, { margin: 1, width: 200 }) })
    } catch (err) { toast((err as Error).message, 'error') }
  }
  const enable = async (e: FormEvent) => {
    e.preventDefault()
    try {
      const r = await api.post<{ recoveryCodes: string[] }>('/auth/2fa/enable', { code })
      setCodes(r.recoveryCodes); setSetup(null); setCode('')
      bus.emit()
    } catch (err) { toast((err as Error).message, 'error') }
  }
  const disable = async (e: FormEvent) => {
    e.preventDefault()
    try {
      await api.post('/auth/2fa/disable', { code })
      setDisabling(false); setCode('')
      toast(t('Verificación en dos pasos desactivada'))
      bus.emit()
    } catch (err) { toast((err as Error).message, 'error') }
  }
  if (!data) return null
  return (
    <div className="card stack">
      <div className="inline"><h2 className="grow"><KeyRound size={18} /> {t('Verificación en dos pasos')}</h2>
        <span className={`chip ${data.enabled ? 'ok' : 'warn'}`}>{data.enabled ? t('Activada') : t('Desactivada')}</span></div>
      {codes && (
        <div className="alert ok stack">
          <b>{t('Guarda estos códigos de recuperación en un lugar seguro.')}</b>
          <span className="small">{t('Cada uno sirve una sola vez si pierdes el móvil. No se volverán a mostrar.')}</span>
          <div className="recovery-codes">{codes.map((c) => <code key={c}>{c}</code>)}</div>
          <div className="inline"><button className="btn" onClick={() => copy(codes.join('\n')).then(() => toast(t('Copiados')))}><Copy size={14} /> {t('Copiar')}</button>
            <button className="btn btn-primary" onClick={() => setCodes(null)}><Check size={14} /> {t('Ya los guardé')}</button></div>
        </div>
      )}
      {!data.enabled && !setup && !codes && (
        <div className="inline"><p className="grow muted small">{t('Además de la contraseña, pide un código de tu móvil (Google Authenticator, Authy, 1Password…). Aunque roben tu contraseña, no podrán entrar.')}</p>
          <button className="btn btn-primary" onClick={start}><ShieldCheck size={16} /> {t('Activar')}</button></div>
      )}
      {setup && (
        <form className="twofa-setup" onSubmit={enable}>
          <img src={setup.qr} alt={t('Código QR')} width={200} height={200} />
          <div className="stack grow">
            <p className="small">{t('1. Escanea el código QR con tu app de autenticación.')}<br />{t('2. Escribe el código de 6 dígitos que muestra.')}</p>
            <span className="small muted">{t('¿No puedes escanear? Introduce esta clave:')} <code className="mono">{setup.secret.match(/.{1,4}/g)?.join(' ')}</code></span>
            <Field label={t('Código')}><input className="code-input" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" maxLength={6} required autoComplete="one-time-code" placeholder="123456" /></Field>
            <div className="inline end"><button type="button" className="btn btn-ghost" onClick={() => setSetup(null)}>{t('Cancelar')}</button><button className="btn btn-primary">{t('Confirmar y activar')}</button></div>
          </div>
        </form>
      )}
      {data.enabled && !codes && (disabling ? (
        <form className="inline" onSubmit={disable}>
          <input className="code-input grow" value={code} onChange={(e) => setCode(e.target.value)} placeholder={t('Código o código de recuperación')} required autoFocus />
          <button type="button" className="btn btn-ghost" onClick={() => setDisabling(false)}>{t('Cancelar')}</button>
          <button className="btn btn-danger">{t('Desactivar')}</button>
        </form>
      ) : (
        <div className="inline"><p className="grow muted small"><Lock size={14} /> {t('Tu cuenta pide un código al entrar. Te quedan {n} códigos de recuperación.', { n: data.recoveryCodesLeft })}</p>
          <button className="btn" onClick={() => setDisabling(true)}>{t('Desactivar')}</button></div>
      ))}
    </div>
  )
}

function Sessions() {
  const { t } = useI18n()
  const { data } = useAsync(() => api.get<any[]>('/auth/sessions'), [])
  return (
    <div className="card stack">
      <h2>{t('Sesiones activas')}</h2>
      {data?.map((s) => (
        <div className="list-row" key={s.id}>
          <Laptop size={18} />
          <span className="grow small"><b>{browserName(s.user_agent)}</b> {s.current && <span className="chip ok">{t('esta sesión')}</span>}<br /><span className="muted">{s.ip} · {t('activa')} {ago(s.last_seen_at)} · {t('desde')} {date(s.created_at)}</span></span>
          {!s.current && <button className="icon-btn danger" onClick={async () => { await api.del(`/auth/sessions/${s.id}`); bus.emit() }} title={t('Cerrar sesión')}><Trash2 size={16} /></button>}
        </div>
      ))}
    </div>
  )
}
const browserName = (ua: string) => {
  const b = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : ua?.split(' ')[0] || '?'
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : ''
  return `${b}${os ? ` · ${os}` : ''}`
}

function GoogleConfig() {
  const { t } = useI18n()
  const toast = useToast()
  const { refresh } = useSession()
  const [cfg, setCfg] = useState<{ configured: boolean; source: string | null; clientId: string; redirectUri: string; defaultRedirectUri: string } | null>(null)
  const [f, setF] = useState({ clientId: '', clientSecret: '', redirectUri: '' })
  useEffect(() => { api.get<any>('/admin/google').then((c) => { setCfg(c); setF({ clientId: c.clientId, clientSecret: '', redirectUri: c.redirectUri }) }) }, [])
  const save = async (e: FormEvent) => {
    e.preventDefault()
    try { await api.put('/admin/google', f); toast(t('Credenciales de Google guardadas')); refresh() } catch (err) { toast((err as Error).message, 'error') }
  }
  if (!cfg) return null
  return (
    <form className="card stack" onSubmit={save}>
      <div className="inline"><h2 className="grow">Google OAuth</h2><span className={`chip ${cfg.configured ? 'ok' : 'warn'}`}>{cfg.configured ? t('Configurado') : t('Sin configurar')}</span></div>
      <p className="muted small">{t('Crea un cliente OAuth "Aplicación web" en Google Cloud Console, habilita Google Drive API y añade esta URI de redirección:')} <code className="copyable" onClick={() => copy(cfg.defaultRedirectUri).then(() => toast(t('Copiado')))}>{cfg.defaultRedirectUri}</code></p>
      {cfg.source === 'env' && <div className="alert">{t('Las credenciales vienen de variables de entorno; lo que guardes aquí se ignorará.')}</div>}
      <div className="grid2">
        <Field label="Client ID"><input value={f.clientId} onChange={(e) => setF({ ...f, clientId: e.target.value })} required /></Field>
        <Field label="Client secret" hint={cfg.configured ? t('Déjalo vacío para conservar el actual') : undefined}><input type="password" value={f.clientSecret} onChange={(e) => setF({ ...f, clientSecret: e.target.value })} autoComplete="new-password" /></Field>
      </div>
      <Field label="Redirect URI"><input value={f.redirectUri} onChange={(e) => setF({ ...f, redirectUri: e.target.value })} /></Field>
      <div className="inline end"><button className="btn btn-primary">{t('Guardar configuración')}</button></div>
    </form>
  )
}

function Users() {
  const { t } = useI18n()
  const toast = useToast()
  const { user } = useSession()
  const { data } = useAsync(() => api.get<any[]>('/admin/users'), [])
  const [del, setDel] = useState<any>(null)
  const setStatus = async (id: string, status: 'active' | 'disabled') => {
    try { await api.patch(`/admin/users/${id}`, { status }); bus.emit() } catch (err) { toast((err as Error).message, 'error') }
  }
  const pendingCount = data?.filter((u) => u.status === 'pending').length ?? 0
  return (
    <div className="card stack">
      <div className="inline"><h2 className="grow">{t('Usuarios')}</h2>{pendingCount > 0 && <span className="chip warn">{t('{n} pendientes de aprobación', { n: pendingCount })}</span>}</div>
      <table className="ftable plain">
        <thead><tr><th>{t('Nombre')}</th><th className="hide-mobile">{t('Correo')}</th><th className="num">{t('Archivos')}</th><th className="num hide-mobile">{t('Cuentas')}</th><th>{t('Estado')}</th><th>{t('Rol')}</th><th /></tr></thead>
        <tbody>
          {data?.map((u) => (
            <tr key={u.id}>
              <td>{u.name}</td><td className="hide-mobile muted">{u.email}</td><td className="num">{u.files} <small className="muted">({bytes(u.bytes)})</small></td><td className="num hide-mobile">{u.accounts}</td>
              <td className="nowrap">
                {u.status === 'pending' ? <button className="btn btn-primary btn-sm" onClick={() => setStatus(u.id, 'active')}><Check size={14} /> {t('Aprobar')}</button>
                  : u.status === 'disabled' ? <button className="btn btn-sm" onClick={() => setStatus(u.id, 'active')}>{t('Reactivar')}</button>
                    : <span className="chip ok">{t('Activo')}</span>}
                {u.twoFactor && <span className="chip ok" title={t('Verificación en dos pasos')}><KeyRound size={12} /> 2FA</span>}
                {u.status === 'active' && u.id !== user?.id && <button className="icon-btn" title={t('Desactivar')} onClick={() => setStatus(u.id, 'disabled')}><UserX size={16} /></button>}
              </td>
              <td><select value={u.role} disabled={u.id === user?.id} onChange={async (e) => { try { await api.patch(`/admin/users/${u.id}`, { role: e.target.value }); bus.emit() } catch (err) { toast((err as Error).message, 'error') } }}><option value="user">{t('Usuario')}</option><option value="admin">Admin</option></select></td>
              <td className="actions">{u.id !== user?.id && <button className="icon-btn danger" onClick={() => setDel(u)}><Trash2 size={16} /></button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {del && <ConfirmDialog title={t('Eliminar usuario')} danger confirm={t('Eliminar')} text={t('Se eliminará {name} y su índice de archivos. Los archivos no se borran de sus proveedores.', { name: del.name })} onClose={() => setDel(null)} onConfirm={async () => { await api.del(`/admin/users/${del.id}`); bus.emit() }} />}
    </div>
  )
}

function System({ local }: { local: boolean }) {
  const { t } = useI18n()
  const toast = useToast()
  const { data } = useAsync(() => api.get<any>('/admin/system'), [])
  // The server hands out a one-time link once the request is confirmed as recent.
  const backup = async () => {
    try { triggerDownload((await api.post<{ url: string }>('/admin/backup')).url) } catch (err) { toast((err as Error).message, 'error') }
  }
  if (!data) return null
  return (
    <div className="card stack">
      <h2>{t('Sistema')}</h2>
      <dl className="props cols">
        <dt>{t('Versión')}</dt><dd>Confluo {data.version}</dd>
        <dt>Node.js</dt><dd>{data.node}</dd>
        <dt>{t('Plataforma')}</dt><dd>{data.platform}</dd>
        <dt>{t('Base de datos')}</dt><dd>{bytes(data.dbBytes)}</dd>
        <dt>{t('Subida máxima')}</dt><dd>{bytes(data.maxUploadBytes)}</dd>
        {local
          ? <><dt>{t('Acceso')}</dt><dd>{t('Solo este equipo, sin contraseña')}</dd></>
          : <><dt>{t('Registro')}</dt><dd>{data.registration === 'open' ? t('Abierto') : data.registration === 'approval' ? t('Con aprobación del administrador') : t('Cerrado')}</dd></>}
        <dt>{t('Cifrado de archivos')}</dt><dd>{data.encryptFiles ? <span className="chip ok"><Lock size={12} /> AES-256-GCM</span> : t('Desactivado')}</dd>
        <dt>{t('Totales')}</dt><dd>{local ? t('{f} archivos · {a} cuentas', { f: data.counts.files, a: data.counts.accounts }) : t('{u} usuarios · {f} archivos · {a} cuentas', { u: data.counts.users, f: data.counts.files, a: data.counts.accounts })}</dd>
      </dl>
      <div className="inline"><button className="btn" onClick={backup}><Download size={16} /> {t('Descargar copia de la base de datos')}</button><span className="muted small">{t('Las credenciales y las claves de los archivos siguen cifradas con ENCRYPTION_KEY: guarda esa clave aparte, sin ella no se pueden recuperar los archivos.')}</span></div>
    </div>
  )
}
