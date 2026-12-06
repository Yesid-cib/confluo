import { useEffect, useState } from 'react'
import { Plus, X, Lock } from 'lucide-react'
import { api, contentUrl } from '../lib/api'
import { bus, useToast } from '../lib/app'
import { bytes, date } from '../lib/format'
import { useI18n } from '../lib/i18n'
import type { FileItem } from '../lib/types'
import { FileIcon, ProviderIcon } from './ui'

export function DetailsPanel({ file, onClose, canEdit }: { file: FileItem; onClose: () => void; canEdit: boolean }) {
  const { t } = useI18n()
  const toast = useToast()
  const [desc, setDesc] = useState(file.description ?? '')
  const [tag, setTag] = useState('')
  const [extra, setExtra] = useState<{ owner?: { name: string; email: string }; path?: { name: string }[] } | null>(null)
  useEffect(() => {
    setDesc(file.description ?? '')
    api.get<any>(`/files/${file.id}`).then(setExtra).catch(() => undefined)
  }, [file.id, file.description])
  const save = async (body: Record<string, unknown>) => {
    try { await api.patch(`/files/${file.id}`, body); bus.emit() } catch (e) { toast((e as Error).message, 'error') }
  }
  const addTag = () => {
    const v = tag.trim().replace(/^#/, '')
    if (!v) return
    save({ tags: [...file.tags, v] })
    setTag('')
  }
  return (
    <aside className="details">
      <div className="details-head">
        <FileIcon kind={file.kind} size={22} />
        <b className="grow ellipsis" title={file.name}>{file.name}</b>
        <button className="icon-btn" onClick={onClose}><X size={18} /></button>
      </div>
      {file.kind === 'image' && <img className="details-thumb" src={contentUrl(file.id)} alt="" />}
      <dl className="props">
        <dt>{t('Tamaño')}</dt><dd>{bytes(file.size)} <span className="muted small">({file.size.toLocaleString()} B)</span></dd>
        <dt>{t('Tipo')}</dt><dd>{file.mime}</dd>
        <dt>{t('Almacenado en')}</dt><dd className="inline"><ProviderIcon provider={file.provider as 'local'} size={14} /> {file.provider === 'shared' ? t('Almacenamiento de {name}', { name: file.accountLabel }) : file.accountLabel}</dd>
        <dt>{t('Ubicación')}</dt><dd>{[t('Mi unidad'), ...(extra?.path?.map((p) => p.name) ?? [])].join(' / ')}</dd>
        {extra?.owner && <><dt>{t('Propietario')}</dt><dd>{extra.owner.name}</dd></>}
        <dt>{t('Subido')}</dt><dd>{date(file.createdAt, true)}</dd>
        <dt>{t('Modificado')}</dt><dd>{date(file.updatedAt, true)}</dd>
        <dt>{t('Cifrado')}</dt><dd className="inline">{file.encrypted ? <span className="chip ok"><Lock size={12} /> AES-256-GCM</span> : <span className="muted">{t('No')}</span>}</dd>
        {file.sha256 && <><dt>SHA-256</dt><dd className="mono small" title={file.sha256}>{file.sha256.slice(0, 24)}…</dd></>}
      </dl>
      <div className="field">
        <span>{t('Etiquetas')}</span>
        <div className="chips">
          {file.tags.map((tg) => <span key={tg} className="chip">#{tg}{canEdit && <button className="chip-x" onClick={() => save({ tags: file.tags.filter((x) => x !== tg) })}><X size={12} /></button>}</span>)}
          {!file.tags.length && <span className="muted small">{t('Sin etiquetas')}</span>}
        </div>
        {canEdit && (
          <div className="inline">
            <input value={tag} onChange={(e) => setTag(e.target.value)} placeholder={t('nueva etiqueta')} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addTag())} className="grow" />
            <button className="icon-btn" onClick={addTag}><Plus size={16} /></button>
          </div>
        )}
      </div>
      <label className="field">
        <span>{t('Descripción')}</span>
        <textarea rows={4} value={desc} disabled={!canEdit} onChange={(e) => setDesc(e.target.value)} onBlur={() => desc !== (file.description ?? '') && save({ description: desc })} placeholder={t('Añade una nota…')} />
      </label>
    </aside>
  )
}
