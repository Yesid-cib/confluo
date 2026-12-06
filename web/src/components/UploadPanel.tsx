import { useState } from 'react'
import { CheckCircle2, ChevronDown, ChevronUp, RotateCw, X, XCircle } from 'lucide-react'
import { useUploads } from '../lib/uploads'
import { bytes } from '../lib/format'
import { useI18n } from '../lib/i18n'

export function UploadPanel() {
  const { jobs, cancel, clear, retry } = useUploads()
  const { t } = useI18n()
  const [open, setOpen] = useState(true)
  if (!jobs.length) return null
  const active = jobs.filter((j) => j.status === 'uploading' || j.status === 'queued')
  const total = jobs.reduce((s, j) => s + j.size, 0)
  const loaded = jobs.reduce((s, j) => s + (j.status === 'done' ? j.size : j.loaded), 0)
  return (
    <div className="upload-panel">
      <div className="up-head">
        <b>{active.length ? t('Subiendo {n} de {m}', { n: active.length, m: jobs.length }) : t('Subidas completadas')}</b>
        <span className="muted small">{bytes(loaded)} / {bytes(total)}</span>
        <button className="icon-btn" onClick={() => setOpen(!open)}>{open ? <ChevronDown size={16} /> : <ChevronUp size={16} />}</button>
        {!active.length && <button className="icon-btn" onClick={clear} title={t('Cerrar')}><X size={16} /></button>}
      </div>
      <div className="bar thin"><span style={{ width: `${total ? (loaded / total) * 100 : 0}%` }} /></div>
      {open && (
        <ul className="up-list">
          {jobs.slice().reverse().map((j) => (
            <li key={j.id}>
              <div className="up-name" title={j.name}>{j.name}</div>
              <div className="small muted">
                {j.status === 'uploading' && <>{Math.round((j.loaded / Math.max(1, j.size)) * 100)}% · {bytes(j.speed ?? 0)}/s</>}
                {j.status === 'queued' && t('En cola')}
                {j.status === 'done' && <span className="ok"><CheckCircle2 size={12} /> {j.account}</span>}
                {j.status === 'error' && <span className="err" title={j.error}><XCircle size={12} /> {j.error}</span>}
                {j.status === 'cancelled' && t('Cancelada')}
              </div>
              {j.status === 'uploading' && <div className="bar thin"><span style={{ width: `${(j.loaded / Math.max(1, j.size)) * 100}%` }} /></div>}
              {(j.status === 'uploading' || j.status === 'queued') && <button className="icon-btn" onClick={() => cancel(j.id)} title={t('Cancelar')}><X size={14} /></button>}
              {(j.status === 'error' || j.status === 'cancelled') && <button className="icon-btn" onClick={() => retry(j.id)} title={t('Reintentar')}><RotateCw size={14} /></button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
