import { useEffect, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { AlertTriangle, ArrowDown, ArrowUp, Cloud, Download, FolderInput, HardDrive, Lock, MoreVertical, Plus, RefreshCw, Server, Trash2, Truck, Unlock } from 'lucide-react'
import { api, type ApiError } from '../lib/api'
import { bus, useAsync, useSession, useToast } from '../lib/app'
import { ago, bytes, pct } from '../lib/format'
import { useI18n } from '../lib/i18n'
import { isGoogle, type Account, type Kind, type Summary } from '../lib/types'
import { googleErrorText, googleOnDevice } from '../lib/google'
import { DriveImport } from '../components/DriveImport'
import { Bar, Empty, Field, Modal, PROVIDERS, ProviderIcon, Spinner, accountColor, kindColor } from '../components/ui'
import { ConfirmDialog } from '../components/dialogs'

type Policy = { mode: string; priority: string[]; rules: { kind: Kind; accountId: string }[]; reservePercent: number; modes: string[]; kinds: Kind[] }

export function StoragePage() {
  const { t } = useI18n()
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const accounts = useAsync(() => api.get<Account[]>('/accounts'), [])
  const summary = useAsync(() => api.get<Summary>('/storage/summary'), [])
  const [adding, setAdding] = useState<null | 's3' | 'webdav' | 'local'>(null)
  const [dialog, setDialog] = useState<React.ReactNode>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const { server, user } = useSession()
  const [importFor, setImportFor] = useState<string | null>(null)
  const [gWait, setGWait] = useState<null | { url: string; cancel: () => void }>(null)

  useEffect(() => {
    if (params.get('connected')) { toast(t('Cuenta de Google Drive conectada')); setParams({}, { replace: true }) }
    if (params.get('error')) { toast(googleErrorText(t, params.get('error')!, server?.maxGoogleAccounts), 'error'); setParams({}, { replace: true }) }
  }, [])
  useEffect(() => {
    if (!menu) return
    const c = () => setMenu(null)
    window.addEventListener('click', c)
    return () => window.removeEventListener('click', c)
  }, [menu])

  const act = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id)
    try { await fn(); bus.emit() } catch (e) { toast((e as Error).message, 'error') } finally { setBusy(null) }
  }
  const kindLabel: Record<string, string> = { image: t('Imágenes'), video: t('Vídeos'), audio: t('Audio'), document: t('Documentos'), archive: t('Comprimidos'), code: t('Código'), other: t('Otros') }
  const s = summary.data
  const list = accounts.data ?? []
  const kinds = Object.entries(s?.byKind ?? {}).sort((a, b) => b[1].bytes - a[1].bytes)
  const kindTotal = kinds.reduce((x, [, v]) => x + v.bytes, 0)
  const google = list.filter(isGoogle)
  const maxGoogle = server?.maxGoogleAccounts ?? 4
  const googleFull = google.length >= maxGoogle
  // Google can be linked through the administrator's own Google app (OAuth) or, with no Google Cloud
  // project at all, through rclone on the device that runs Confluo.
  const googleMode = server?.googleLogin ? 'oauth' : server?.googleLocal && server?.onDevice ? 'device' : null
  const googleWhyNot = googleFull ? t('Ya tienes {n} cuentas de Google enlazadas, que es el máximo.', { n: maxGoogle })
    : googleMode ? ''
      : !server?.googleLocal ? t('Instala rclone en el equipo de Confluo para conectar Google sin Google Cloud (https://rclone.org/install/)')
        : t('Conecta Google desde el propio equipo donde corre Confluo')
  // Linking a Google account is a sensitive action: confirm who you are first (if the sign-in is old),
  // then leave for Google.
  const connectOAuth = async () => {
    try {
      await api.get('/auth/recent')
      window.location.href = '/api/oauth/google/start?flow=connect'
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }
  const connectGoogle = async () => {
    try {
      const r = await googleOnDevice('connect', { onWaiting: (url, cancel) => setGWait({ url, cancel }) })
      if (r.status === 'done') { toast(t('Cuenta de Google Drive conectada. Ya puedes cerrar la ventana de Google.')); bus.emit() }
      else if (r.status === 'error') toast(googleErrorText(t, r.error ?? '', maxGoogle), 'error')
    } catch (e) {
      const err = e as ApiError
      toast(err.code === 'GOOGLE_LIMIT' ? googleErrorText(t, 'google_limit', maxGoogle) : err.message, 'error')
    } finally {
      setGWait(null)
    }
  }

  return (
    <div className="page">
      <div className="page-head"><h1>{t('Almacenamiento')}</h1></div>
      <div className="grid-cards">
        <div className="card hero-card">
          <div className="muted small">{list.length === 1 ? t('Almacenamiento de 1 cuenta') : t('Almacenamiento compartido de {n} cuentas', { n: list.length })}</div>
          <div className="hero-num">{bytes(s?.usedBytes ?? 0)} <span className="muted">/ {s?.totalBytes === null ? '∞' : bytes(s?.totalBytes ?? 0)}</span></div>
          <div className="stacked-bar">
            {list.filter((a) => a.usedBytes > 0).map((a) => (
              <span key={a.id} title={`${a.label}: ${bytes(a.usedBytes)}`} style={{ width: `${s?.totalBytes ? (a.usedBytes / s.totalBytes) * 100 : 100 / list.length}%`, background: accountColor(a.id) }} />
            ))}
          </div>
          <div className="hero-legend">{list.map((a) => <span key={a.id}><i style={{ background: accountColor(a.id) }} />{a.label} <b>{bytes(a.usedBytes)}</b> / {a.totalBytes === null ? '∞' : bytes(a.totalBytes)}</span>)}</div>
          <div className="muted small">{t('{free} libres en {n} cuentas', { free: s?.availableBytes === null ? '∞' : bytes(s?.availableBytes ?? 0), n: list.length })} · {t('Papelera')}: {bytes(s?.trash.bytes ?? 0)}</div>
          <div className="muted small">{t('Cada cuenta aporta su espacio a una sola unidad: los archivos se reparten automáticamente.')}</div>
        </div>
        <div className="card">
          <div className="muted small">{t('Por tipo de archivo')}</div>
          <div className="stacked-bar">{kinds.map(([k, v]) => <span key={k} title={kindLabel[k]} style={{ width: `${kindTotal ? (v.bytes / kindTotal) * 100 : 0}%`, background: kindColor(k as Kind) }} />)}</div>
          <div className="legend">{kinds.map(([k, v]) => <span key={k}><i style={{ background: kindColor(k as Kind) }} /> {kindLabel[k]} <b>{bytes(v.bytes)}</b> <small className="muted">({v.count})</small></span>)}</div>
          {!kinds.length && <p className="muted small">{t('Aún no hay archivos.')}</p>}
        </div>
      </div>

      <div className="section-head">
        <h2>{t('Cuentas conectadas')}</h2>
        <div className="inline">
          {google.length > 0 && <button className="btn btn-primary" onClick={() => setImportFor(google[0].id)}><FolderInput size={16} /> {t('Pasar desde Google Drive')}</button>}
          {googleMode === 'oauth' && !googleFull
            ? <button className="btn" onClick={connectOAuth}><Cloud size={16} /> Google Drive <small className="muted">{google.length}/{maxGoogle}</small></button>
            : <button className="btn" disabled={!googleMode || googleFull || !!gWait} title={googleWhyNot} onClick={connectGoogle}><Cloud size={16} /> Google Drive <small className="muted">{google.length}/{maxGoogle}</small></button>}
          <button className="btn" onClick={() => setAdding('s3')}><Server size={16} /> S3</button>
          <button className="btn" onClick={() => setAdding('webdav')}><Server size={16} /> WebDAV</button>
          {user?.role === 'admin' && <button className="btn" onClick={() => setAdding('local')}><HardDrive size={16} /> {t('Disco local')}</button>}
        </div>
      </div>

      {gWait && (
        <div className="alert google-wait">
          <Cloud size={16} /> <span className="grow">{t('Termina de iniciar sesión en la ventana de Google. Si no se abrió, ')}<a href={gWait.url} target="_blank" rel="noreferrer">{t('ábrela aquí')}</a>.</span>
          <button className="btn btn-sm" onClick={gWait.cancel}>{t('Cancelar')}</button>
        </div>
      )}
      {googleWhyNot && !googleFull && !list.length && <p className="muted small">{googleWhyNot}</p>}
      {!list.length && !accounts.loading && <Empty icon={<Plus size={40} />} title={t('Conecta tu primera cuenta')} hint={t('Necesitas al menos una cuenta de almacenamiento para subir archivos.')} />}
      <div className="accounts">
        {list.map((a) => (
          <div className={`card account ${a.status === 'error' ? 'has-error' : ''}`} key={a.id}>
            <div className="inline">
              <ProviderIcon provider={a.provider} size={20} />
              <div className="grow">
                <i className="acc-dot" style={{ background: accountColor(a.id) }} /><b>{a.label}</b> {a.readOnly && <span className="chip"><Lock size={11} /> {t('Solo lectura')}</span>}
                <div className="muted small">{t(PROVIDERS[a.provider].name)} · {(a.fileCount === 1 ? t('1 archivo') : t('{n} archivos', { n: a.fileCount }))} · {t('sincronizado')} {ago(a.quotaSyncedAt)}</div>
              </div>
              {busy === a.id ? <Spinner /> : (
                <div className="menu-wrap">
                  <button className="icon-btn" onClick={(e) => { e.stopPropagation(); setMenu(menu === a.id ? null : a.id) }}><MoreVertical size={18} /></button>
                  {menu === a.id && (
                    <div className="menu right" onClick={(e) => e.stopPropagation()}>
                      {isGoogle(a) && <button onClick={() => { setMenu(null); setImportFor(a.id) }}><FolderInput size={16} /> {t('Pasar desde Google Drive')}</button>}
                      <button onClick={() => { setMenu(null); act(a.id, () => api.post(`/accounts/${a.id}/sync`)) }}><RefreshCw size={16} /> {t('Actualizar cuota')}</button>
                      <button onClick={() => { setMenu(null); act(a.id, async () => { const r = await api.post<{ imported: number; missing: number }>(`/accounts/${a.id}/import`); toast(t('{n} archivos importados', { n: r.imported }) + (r.missing ? ` · ${t('{n} no encontrados en el proveedor', { n: r.missing })}` : '')) }) }}><Download size={16} /> {t('Importar archivos externos')}</button>
                      <button onClick={() => { setMenu(null); act(a.id, () => api.patch(`/accounts/${a.id}`, { readOnly: !a.readOnly })) }}>{a.readOnly ? <Unlock size={16} /> : <Lock size={16} />} {a.readOnly ? t('Permitir nuevas subidas') : t('No subir más aquí')}</button>
                      <button onClick={() => { setMenu(null); setDialog(<ConfirmDialog title={t('Vaciar cuenta')} text={t('Todos los archivos de "{name}" se moverán a tus otras cuentas.', { name: a.label })} confirm={t('Mover archivos')} onClose={() => setDialog(null)} onConfirm={() => act(a.id, async () => { const r = await api.post<{ moved: number; failed: string[] }>(`/accounts/${a.id}/evacuate`); toast(t('{n} archivos movidos', { n: r.moved }) + (r.failed.length ? ` · ${r.failed.length} ✗` : ''), r.failed.length ? 'error' : 'ok') })} />) }}><Truck size={16} /> {t('Mover todo a otras cuentas')}</button>
                      <button className="danger" onClick={() => { setMenu(null); setDialog(<ConfirmDialog title={t('Desconectar cuenta')} danger confirm={t('Desconectar')} text={a.fileCount ? t('Esta cuenta tiene {n} archivos. Si la desconectas, Confluo los olvidará (no se borran del proveedor).', { n: a.fileCount }) : t('¿Desconectar "{name}"?', { name: a.label })} onClose={() => setDialog(null)} onConfirm={() => act(a.id, () => api.del(`/accounts/${a.id}?force=1`))} />) }}><Trash2 size={16} /> {t('Desconectar')}</button>
                    </div>
                  )}
                </div>
              )}
            </div>
            <Bar used={a.usedBytes} total={a.totalBytes} />
            <div className="inline small">
              <span className="muted">{t('{used} de {total}', { used: bytes(a.usedBytes), total: a.totalBytes === null ? t('ilimitado') : bytes(a.totalBytes) })}</span>
              <span className="push muted">{a.totalBytes ? `${pct(a.usedBytes, a.totalBytes).toFixed(0)}%` : ''} · {t('Confluo')}: {bytes(a.appBytes)}</span>
            </div>
            {a.lastError && <div className="alert error small"><AlertTriangle size={14} /> {a.lastError}</div>}
          </div>
        ))}
      </div>

      {list.length > 0 && <RoutingCard accounts={list} />}
      {adding && <AddAccount kind={adding} onClose={() => setAdding(null)} />}
      {importFor && <DriveImport accounts={google} accountId={importFor} onClose={() => setImportFor(null)} />}
      {dialog}
    </div>
  )
}

function RoutingCard({ accounts }: { accounts: Account[] }) {
  const { t } = useI18n()
  const toast = useToast()
  const [p, setP] = useState<Policy | null>(null)
  useEffect(() => { api.get<Policy>('/storage/routing').then(setP) }, [])
  if (!p) return null
  const order = [...p.priority.filter((id) => accounts.some((a) => a.id === id)), ...accounts.filter((a) => !p.priority.includes(a.id)).map((a) => a.id)]
  const label = (id: string) => accounts.find((a) => a.id === id)?.label ?? '?'
  const move = (i: number, d: number) => {
    const next = [...order]
    ;[next[i], next[i + d]] = [next[i + d], next[i]]
    setP({ ...p, priority: next })
  }
  const save = async () => {
    try {
      await api.put('/storage/routing', { mode: p.mode, priority: order, rules: p.rules, reservePercent: p.reservePercent })
      toast(t('Política de subida guardada'))
    } catch (e) { toast((e as Error).message, 'error') }
  }
  const modes: Record<string, [string, string]> = {
    most_available: [t('Más espacio libre'), t('Cada archivo va a la cuenta con más bytes libres.')],
    balanced: [t('Equilibrado'), t('Mantiene todas las cuentas al mismo porcentaje de uso.')],
    round_robin: [t('Rotación'), t('Reparte los archivos por turnos entre las cuentas.')],
    priority: [t('Prioridad'), t('Usa la primera cuenta de la lista que tenga sitio.')],
    fill_first: [t('Llenar en orden'), t('Llena por completo cada cuenta antes de pasar a la siguiente.')],
  }
  const kindLabel: Record<string, string> = { image: t('Imágenes'), video: t('Vídeos'), audio: t('Audio'), document: t('Documentos'), archive: t('Comprimidos'), code: t('Código'), other: t('Otros') }
  return (
    <div className="card stack routing">
      <h2>{t('¿Dónde se guarda cada archivo?')}</h2>
      <div className="mode-grid">
        {p.modes.map((m) => (
          <label key={m} className={`mode ${p.mode === m ? 'on' : ''}`}>
            <input type="radio" name="mode" checked={p.mode === m} onChange={() => setP({ ...p, mode: m })} />
            <b>{modes[m]?.[0] ?? m}</b><small className="muted">{modes[m]?.[1]}</small>
          </label>
        ))}
      </div>
      {(p.mode === 'priority' || p.mode === 'fill_first' || p.mode === 'round_robin') && (
        <div className="field"><span>{t('Orden de las cuentas')}</span>
          <ol className="order">
            {order.map((id, i) => (
              <li key={id}><span className="grow">{i + 1}. {label(id)}</span>
                <button className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={14} /></button>
                <button className="icon-btn" disabled={i === order.length - 1} onClick={() => move(i, 1)}><ArrowDown size={14} /></button>
              </li>
            ))}
          </ol>
        </div>
      )}
      <div className="field">
        <span>{t('Reglas por tipo de archivo')} <small className="muted">({t('tienen prioridad sobre el modo')})</small></span>
        {p.rules.map((r, i) => (
          <div className="inline" key={i}>
            <select value={r.kind} onChange={(e) => setP({ ...p, rules: p.rules.map((x, j) => (j === i ? { ...x, kind: e.target.value as Kind } : x)) })}>{p.kinds.map((k) => <option key={k} value={k}>{kindLabel[k]}</option>)}</select>
            <span>→</span>
            <select value={r.accountId} onChange={(e) => setP({ ...p, rules: p.rules.map((x, j) => (j === i ? { ...x, accountId: e.target.value } : x)) })}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select>
            <button className="icon-btn danger" onClick={() => setP({ ...p, rules: p.rules.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
          </div>
        ))}
        <button className="btn btn-ghost" onClick={() => setP({ ...p, rules: [...p.rules, { kind: 'video', accountId: accounts[0].id }] })}><Plus size={14} /> {t('Añadir regla')}</button>
      </div>
      <Field label={t('Reserva de seguridad: {n}%', { n: p.reservePercent })} hint={t('Deja libre este porcentaje de cada cuenta (útil para Gmail/Fotos en cuentas de Google).')}>
        <input type="range" min={0} max={30} value={p.reservePercent} onChange={(e) => setP({ ...p, reservePercent: Number(e.target.value) })} />
      </Field>
      <div className="inline end"><button className="btn btn-primary" onClick={save}>{t('Guardar política')}</button></div>
    </div>
  )
}

function AddAccount({ kind, onClose }: { kind: 's3' | 'webdav' | 'local'; onClose: () => void }) {
  const { t } = useI18n()
  const toast = useToast()
  const { user } = useSession()
  const [f, setF] = useState<Record<string, string | boolean>>({ region: 'auto', prefix: 'confluo', basePath: 'Confluo' })
  const [busy, setBusy] = useState(false)
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value })
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      await api.post(`/accounts/${kind}`, f)
      toast(t('Cuenta conectada'))
      bus.emit()
      onClose()
    } catch (err) { toast((err as Error).message, 'error') } finally { setBusy(false) }
  }
  const presets: Record<string, Record<string, string | boolean>> = {
    'Cloudflare R2': { endpoint: 'https://<ACCOUNT_ID>.r2.cloudflarestorage.com', region: 'auto' },
    'Backblaze B2': { endpoint: 'https://s3.<region>.backblazeb2.com', region: 'us-west-004' },
    'MinIO': { endpoint: 'http://localhost:9000', region: 'us-east-1', forcePathStyle: true },
    'AWS S3': { endpoint: '', region: 'us-east-1' },
  }
  return (
    <Modal title={kind === 's3' ? t('Conectar almacenamiento S3') : kind === 'webdav' ? t('Conectar WebDAV') : t('Añadir disco local')} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label={t('Nombre')}><input value={String(f.label ?? '')} onChange={set('label')} placeholder={kind === 'local' ? t('Disco local') : ''} /></Field>
        {kind === 's3' && (
          <>
            <div className="chips">{Object.entries(presets).map(([n, v]) => <button type="button" key={n} className="chip" onClick={() => setF({ ...f, ...v })}>{n}</button>)}</div>
            <Field label="Endpoint" hint={t('Vacío para AWS S3')}><input value={String(f.endpoint ?? '')} onChange={set('endpoint')} placeholder="https://…" /></Field>
            <div className="grid2">
              <Field label="Bucket"><input value={String(f.bucket ?? '')} onChange={set('bucket')} required /></Field>
              <Field label={t('Región')}><input value={String(f.region ?? '')} onChange={set('region')} /></Field>
              <Field label="Access key ID"><input value={String(f.accessKeyId ?? '')} onChange={set('accessKeyId')} required autoComplete="off" /></Field>
              <Field label="Secret access key"><input type="password" value={String(f.secretAccessKey ?? '')} onChange={set('secretAccessKey')} required autoComplete="new-password" /></Field>
              <Field label={t('Prefijo')}><input value={String(f.prefix ?? '')} onChange={set('prefix')} /></Field>
              <Field label={t('Cuota (GB, opcional)')}><input type="number" step="any" min={0} value={String(f.quotaGb ?? '')} onChange={set('quotaGb')} /></Field>
            </div>
            <label className="check"><input type="checkbox" checked={!!f.forcePathStyle} onChange={set('forcePathStyle')} /> {t('Forzar path-style (MinIO y similares)')}</label>
          </>
        )}
        {kind === 'webdav' && (
          <>
            <Field label="URL" hint={t('Nextcloud: https://servidor/remote.php/dav/files/USUARIO')}><input value={String(f.url ?? '')} onChange={set('url')} required placeholder="https://…" /></Field>
            <div className="grid2">
              <Field label={t('Usuario')}><input value={String(f.username ?? '')} onChange={set('username')} required autoComplete="off" /></Field>
              <Field label={t('Contraseña de aplicación')}><input type="password" value={String(f.password ?? '')} onChange={set('password')} required autoComplete="new-password" /></Field>
              <Field label={t('Carpeta')}><input value={String(f.basePath ?? '')} onChange={set('basePath')} /></Field>
              <Field label={t('Cuota (GB, opcional)')} hint={t('Si el servidor no la informa')}><input type="number" step="any" min={0} value={String(f.quotaGb ?? '')} onChange={set('quotaGb')} /></Field>
            </div>
          </>
        )}
        {kind === 'local' && (
          <>
            <p className="muted small">{t('Guarda archivos en el disco del servidor de Confluo. Útil como respaldo o para discos externos montados.')}</p>
            <Field label={t('Cuota (GB)')} hint={user?.role === 'admin' ? t('Vacío = todo el espacio libre del disco') : undefined}><input type="number" step="any" min={0} value={String(f.quotaGb ?? '')} onChange={set('quotaGb')} required={user?.role !== 'admin'} /></Field>
            {user?.role === 'admin' && <Field label={t('Directorio (opcional, admin)')} hint={t('Debe estar dentro de LOCAL_ROOTS')}><input value={String(f.path ?? '')} onChange={set('path')} placeholder="/mnt/disco" /></Field>}
          </>
        )}
        <div className="modal-foot inline"><button type="button" className="btn" onClick={onClose}>{t('Cancelar')}</button><button className="btn btn-primary" disabled={busy}>{busy ? t('Probando conexión…') : t('Conectar')}</button></div>
      </form>
    </Modal>
  )
}
