import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronRight, CircleX, FolderInput, RefreshCw } from 'lucide-react'
import { api, serverText } from '../lib/api'
import { bus, useToast } from '../lib/app'
import { bytes, date } from '../lib/format'
import { useI18n } from '../lib/i18n'
import type { Account, DriveItem, ImportJob, Kind } from '../lib/types'
import { FileIcon, FolderGlyph, Modal, Spinner } from './ui'

const EXT: [Kind, string[]][] = [
  ['image', ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'svg', 'bmp', 'avif']],
  ['video', ['mp4', 'mov', 'mkv', 'webm', 'avi']],
  ['audio', ['mp3', 'wav', 'ogg', 'flac', 'm4a']],
  ['archive', ['zip', 'rar', '7z', 'tar', 'gz']],
  ['document', ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'txt', 'md', 'csv', 'epub']],
  ['code', ['js', 'ts', 'py', 'json', 'html', 'css', 'sh', 'sql', 'yml', 'yaml']],
]
function kindOf(item: DriveItem): Kind {
  if (item.exportAs) return item.exportAs.mime.startsWith('image/') ? 'image' : 'document'
  const m = item.mimeType
  if (m.startsWith('image/')) return 'image'
  if (m.startsWith('video/')) return 'video'
  if (m.startsWith('audio/')) return 'audio'
  const ext = item.name.split('.').pop()?.toLowerCase() ?? ''
  return EXT.find(([, list]) => list.includes(ext))?.[0] ?? 'other'
}

const running = (j: ImportJob | null) => !!j && (j.status === 'scanning' || j.status === 'running')

/** "Pasar desde Google Drive": pick files and folders from a linked Google account and bring them in. */
export function DriveImport({ accounts, accountId, onClose }: { accounts: Account[]; accountId?: string; onClose: () => void }) {
  const { t } = useI18n()
  const toast = useToast()
  const navigate = useNavigate()
  const [acc, setAcc] = useState(accountId ?? accounts[0]?.id ?? '')
  const [top, setTop] = useState<'root' | 'shared'>('root')
  const [stack, setStack] = useState<{ id: string; name: string }[]>([])
  const parent = stack.length ? stack[stack.length - 1].id : top
  const [items, setItems] = useState<DriveItem[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<Map<string, DriveItem>>(new Map())
  const [move, setMove] = useState(false)
  const [intoFolder, setIntoFolder] = useState(true)
  const [job, setJob] = useState<ImportJob | null>(null)
  const [starting, setStarting] = useState(false)

  // If an import is already running (dialog closed and opened again), show its progress.
  useEffect(() => {
    api.get<ImportJob[]>('/drive/imports').then((list) => {
      const live = list.find((j) => j.status === 'scanning' || j.status === 'running')
      if (live) setJob(live)
    }).catch(() => undefined)
  }, [])

  const load = async (pageToken = '') => {
    if (!acc) return
    setLoading(true)
    setError('')
    try {
      const r = await api.get<{ items: DriveItem[]; nextPageToken: string | null }>(
        `/drive/${acc}/browse?parent=${encodeURIComponent(parent)}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`,
      )
      setItems((prev) => (pageToken ? [...prev, ...r.items] : r.items))
      setNext(r.nextPageToken)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => { setItems([]); setNext(null); void load() }, [acc, parent])

  // Follow the import until it ends.
  useEffect(() => {
    if (!running(job)) return
    const timer = setTimeout(async () => {
      try { setJob(await api.get<ImportJob>(`/drive/imports/${job!.id}`)) } catch { /* try again on the next tick */ setJob({ ...job! }) }
    }, 1000)
    return () => clearTimeout(timer)
  }, [job])
  useEffect(() => { if (job && !running(job)) bus.emit() }, [job?.status])

  const toggle = (item: DriveItem) => setSelected((prev) => {
    const nextSel = new Map(prev)
    if (nextSel.has(item.id)) nextSel.delete(item.id); else nextSel.set(item.id, item)
    return nextSel
  })
  const selectable = items.filter((i) => i.importable)
  const allOn = selectable.length > 0 && selectable.every((i) => selected.has(i.id))
  const toggleAll = () => setSelected((prev) => {
    const nextSel = new Map(prev)
    for (const i of selectable) if (allOn) nextSel.delete(i.id); else nextSel.set(i.id, i)
    return nextSel
  })
  const switchAccount = (id: string) => { setAcc(id); setStack([]); setTop('root'); setSelected(new Map()) }
  const switchTop = (v: 'root' | 'shared') => { setTop(v); setStack([]) }

  const start = async () => {
    setStarting(true)
    try {
      const j = await api.post<ImportJob>(`/drive/${acc}/import`, {
        items: [...selected.keys()], deleteOriginal: move, newFolder: intoFolder ? t('Desde Google Drive') : undefined,
      })
      setJob(j)
      setSelected(new Map())
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setStarting(false)
    }
  }

  if (job) return <ImportProgress job={job} onClose={onClose} onMore={() => { setJob(null); void load() }} onOpen={() => { onClose(); navigate(job.folderId ? `/folder/${job.folderId}` : '/') }} />

  const account = accounts.find((a) => a.id === acc)
  return (
    <Modal wide title={<><FolderInput size={20} /> {t('Pasar desde Google Drive')}</>} onClose={onClose}
      footer={<>
        <span className="muted small grow">{selected.size ? (selected.size === 1 ? t('1 seleccionado') : t('{n} seleccionados', { n: selected.size })) : t('Elige archivos o carpetas')}</span>
        <button className="btn" onClick={onClose}>{t('Cancelar')}</button>
        <button className="btn btn-primary" disabled={!selected.size || starting} onClick={start}>{starting ? t('Un momento…') : t('Pasar a Confluo')}</button>
      </>}>
      <div className="stack">
        <div className="inline">
          {accounts.length > 1 ? (
            <select value={acc} onChange={(e) => switchAccount(e.target.value)} aria-label={t('Cuenta de Google')}>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
            </select>
          ) : <b>{account?.label}</b>}
          <div className="segmented push" role="tablist">
            <button role="tab" aria-selected={top === 'root'} className={top === 'root' ? 'on' : ''} onClick={() => switchTop('root')}>{t('Mi unidad')}</button>
            <button role="tab" aria-selected={top === 'shared'} className={top === 'shared' ? 'on' : ''} onClick={() => switchTop('shared')}>{t('Compartido conmigo')}</button>
          </div>
        </div>

        <nav className="drive-crumbs" aria-label={t('Ruta')}>
          <button className="link" onClick={() => setStack([])}>{top === 'root' ? t('Mi unidad') : t('Compartido conmigo')}</button>
          {stack.map((c, i) => (
            <span key={c.id} className="inline"><ChevronRight size={14} className="muted" /><button className="link" onClick={() => setStack(stack.slice(0, i + 1))}>{c.name}</button></span>
          ))}
        </nav>

        <div className="drive-list" role="list">
          {selectable.length > 0 && (
            <label className="drive-row head">
              <input type="checkbox" checked={allOn} onChange={toggleAll} /> <span className="muted small">{t('Seleccionar todo')}</span>
            </label>
          )}
          {items.map((item) => (
            <div key={item.id} role="listitem" className={`drive-row ${selected.has(item.id) ? 'on' : ''} ${item.importable ? '' : 'disabled'}`}>
              <input type="checkbox" checked={selected.has(item.id)} disabled={!item.importable} onChange={() => toggle(item)} aria-label={item.name}
                title={item.importable ? '' : t('Este tipo de documento de Google no se puede pasar')} />
              {item.folder ? <FolderGlyph color="#5b7cfa" size={18} /> : <FileIcon kind={kindOf(item)} size={18} />}
              {item.folder
                ? <button className="drive-name link" onClick={() => setStack([...stack, { id: item.id, name: item.name }])}>{item.name}</button>
                : <span className="drive-name" onClick={() => item.importable && toggle(item)}>{item.name}</span>}
              <span className="muted small drive-meta">
                {item.folder ? t('Carpeta') : item.exportAs ? t('Documento de Google → .{ext}', { ext: item.exportAs.ext }) : bytes(item.size ?? 0)}
                {item.modifiedTime && <> · {date(item.modifiedTime)}</>}
              </span>
            </div>
          ))}
          {loading && <div className="drive-row center"><Spinner /></div>}
          {!loading && !error && !items.length && <div className="drive-row muted center">{t('Esta carpeta está vacía')}</div>}
          {error && <div className="alert error small"><CircleX size={14} /> {error} <button className="link" onClick={() => load()}><RefreshCw size={12} /> {t('Reintentar')}</button></div>}
          {next && !loading && <button className="btn btn-ghost wide" onClick={() => load(next)}>{t('Cargar más')}</button>}
        </div>

        <label className="check"><input type="checkbox" checked={intoFolder} onChange={(e) => setIntoFolder(e.target.checked)} /> {t('Guardar en una carpeta nueva «{name}»', { name: t('Desde Google Drive') })}</label>
        <label className="check"><input type="checkbox" checked={move} onChange={(e) => setMove(e.target.checked)} /> {t('Mover: enviar los originales a la papelera de Google Drive cuando estén copiados')}</label>
        <p className="muted small">
          {t('Los archivos se cifran y se guardan en la cuenta de tu almacenamiento compartido que tenga sitio. Los documentos de Google se convierten a Word, Excel o PowerPoint y el original se queda en Drive.')}
          {move && <> {t('La papelera de Google conserva los originales 30 días y siguen ocupando espacio hasta que la vacíes.')}</>}
        </p>
      </div>
    </Modal>
  )
}

function ImportProgress({ job, onClose, onMore, onOpen }: { job: ImportJob; onClose: () => void; onMore: () => void; onOpen: () => void }) {
  const { t } = useI18n()
  const live = running(job)
  const pctDone = job.total ? Math.round((job.done / job.total) * 100) : 0
  const title = job.status === 'scanning' ? t('Buscando archivos…')
    : job.status === 'running' ? t('Pasando {done} de {total}…', { done: job.done, total: job.total })
      : job.status === 'done' ? t('Listo: {n} archivos pasados a Confluo', { n: job.imported })
        : job.status === 'cancelled' ? t('Importación cancelada')
          : t('La importación falló')
  const cancel = () => api.post(`/drive/imports/${job.id}/cancel`).catch(() => undefined)
  return (
    <Modal title={<><FolderInput size={20} /> {t('Pasar desde Google Drive')}</>} onClose={onClose}
      footer={live ? <>
        <button className="btn" onClick={cancel}>{t('Cancelar importación')}</button>
        <button className="btn btn-primary" onClick={onClose}>{t('Seguir en segundo plano')}</button>
      </> : <>
        <button className="btn" onClick={onMore}>{t('Pasar más archivos')}</button>
        <button className="btn btn-primary" onClick={onOpen}>{t('Abrir carpeta')}</button>
      </>}>
      <div className="stack">
        <div className="inline">{live && <Spinner />}<b>{title}</b></div>
        <div className="bar" role="progressbar" aria-valuenow={pctDone} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: `${job.status === 'scanning' ? 5 : Math.max(pctDone, 2)}%`, background: 'var(--accent)' }} />
        </div>
        {job.current && <div className="muted small ellipsis">{job.current}</div>}
        <div className="stat-row">
          <span><b>{job.imported}</b> {t('pasados')}</span>
          {job.skipped > 0 && <span><b>{job.skipped}</b> {t('ya estaban')}</span>}
          <span><b>{bytes(job.bytes)}</b></span>
          {job.errors.length > 0 && <span className="danger-text"><b>{job.errors.length}</b> {t('con errores')}</span>}
        </div>
        <div className="muted small">{t('Desde {account}', { account: job.accountLabel })}{job.deleteOriginal ? ` · ${t('los originales van a la papelera de Google Drive')}` : ''}</div>
        {job.keptOriginals > 0 && <div className="muted small">{job.keptOriginals === 1
          ? t('1 documento de Google se quedó en Drive (se convirtió, no se movió).')
          : t('{n} documentos de Google se quedaron en Drive (se convirtieron, no se movieron).', { n: job.keptOriginals })}</div>}
        {job.error && <div className="alert error small">{serverText(job.error)}</div>}
        {job.errors.length > 0 && (
          <details className="import-errors">
            <summary>{t('Ver errores')}</summary>
            <ul>{job.errors.slice(0, 100).map((e, i) => <li key={i}><b>{e.name}</b>: {serverText(e.message)}</li>)}</ul>
          </details>
        )}
      </div>
    </Modal>
  )
}
