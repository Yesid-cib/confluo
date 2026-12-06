import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react'
import { bytes } from '../lib/format'
import { useI18n } from '../lib/i18n'
import type { Kind } from '../lib/types'
import { FileIcon } from './ui'

export interface Previewable { id: string; name: string; mime: string; kind: Kind; size: number }

export function canPreview(f: Previewable) {
  return ['image', 'video', 'audio'].includes(f.kind) || f.mime === 'application/pdf' || isText(f)
}
const isText = (f: Previewable) => f.size < 1024 * 1024 && (f.mime.startsWith('text/') || /json|xml|javascript|yaml|toml|x-sh/.test(f.mime) || f.kind === 'code')

/** Renders the content of a file. `src` builds the URL for inline content or download. */
export function FileView({ file, src }: { file: Previewable; src: (download: boolean) => string }) {
  const { t } = useI18n()
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    setText(null)
    if (isText(file) && file.kind !== 'image') fetch(src(false)).then((r) => r.text()).then(setText).catch(() => setText(''))
  }, [file.id])
  if (file.kind === 'image') return <img className="pv-media" src={src(false)} alt={file.name} />
  if (file.kind === 'video') return <video className="pv-media" src={src(false)} controls autoPlay playsInline />
  if (file.kind === 'audio') return <div className="pv-audio"><FileIcon kind="audio" size={64} /><audio src={src(false)} controls autoPlay /></div>
  if (file.mime === 'application/pdf') return <iframe className="pv-frame" src={src(false)} title={file.name} />
  if (isText(file)) return <pre className="pv-text">{text ?? t('Cargando…')}</pre>
  return (
    <div className="pv-none">
      <FileIcon kind={file.kind} size={72} />
      <h3>{file.name}</h3>
      <p className="muted">{t('No hay vista previa para este tipo de archivo')} · {bytes(file.size)}</p>
      <a className="btn btn-primary" href={src(true)}><Download size={16} /> {t('Descargar')}</a>
    </div>
  )
}

export function Preview({ files, index, onClose, src }: { files: Previewable[]; index: number; onClose: () => void; src: (f: Previewable, download: boolean) => string }) {
  const { t } = useI18n()
  const [i, setI] = useState(index)
  const file = files[i]
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowRight') setI((x) => Math.min(files.length - 1, x + 1))
      if (e.key === 'ArrowLeft') setI((x) => Math.max(0, x - 1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [files.length, onClose])
  if (!file) return null
  return (
    <div className="preview" role="dialog" aria-modal="true">
      <div className="pv-bar">
        <FileIcon kind={file.kind} />
        <span className="pv-name">{file.name}</span>
        <span className="muted small">{bytes(file.size)} · {i + 1}/{files.length}</span>
        <a className="icon-btn" href={src(file, true)} title={t('Descargar')}><Download size={18} /></a>
        <button className="icon-btn" onClick={onClose} title={t('Cerrar')}><X size={20} /></button>
      </div>
      <div className="pv-stage" onClick={(e) => e.target === e.currentTarget && onClose()}>
        {i > 0 && <button className="pv-nav left" onClick={() => setI(i - 1)} aria-label="prev"><ChevronLeft size={28} /></button>}
        <FileView key={file.id} file={file} src={(d) => src(file, d)} />
        {i < files.length - 1 && <button className="pv-nav right" onClick={() => setI(i + 1)} aria-label="next"><ChevronRight size={28} /></button>}
      </div>
    </div>
  )
}
