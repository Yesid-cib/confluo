import { Copy, Trash2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import { api, contentUrl } from '../lib/api'
import { bus, useAsync, useToast } from '../lib/app'
import { bytes, date } from '../lib/format'
import { useI18n } from '../lib/i18n'
import type { Kind } from '../lib/types'
import { Empty, FileIcon } from '../components/ui'

interface Group { sha256: string; size: number; wastedBytes: number; files: { id: string; name: string; folderId: string | null; createdAt: string; kind: Kind }[] }

export function DuplicatesPage() {
  const { t } = useI18n()
  const toast = useToast()
  const { data, loading } = useAsync(() => api.get<Group[]>('/storage/duplicates'), [])
  const wasted = (data ?? []).reduce((s, g) => s + g.wastedBytes, 0)
  const keepOldest = async (groups: Group[]) => {
    const ids = groups.flatMap((g) => g.files.slice(1).map((f) => f.id))
    await api.post('/batch', { action: 'trash', fileIds: ids })
    toast(t('{n} copias movidas a la papelera', { n: ids.length }))
    bus.emit()
  }
  return (
    <div className="page">
      <div className="page-head">
        <h1>{t('Duplicados')}</h1>
        {!!data?.length && <button className="btn btn-primary push" onClick={() => keepOldest(data)}><Trash2 size={16} /> {t('Conservar solo el original ({size})', { size: bytes(wasted) })}</button>}
      </div>
      <p className="muted">{t('Confluo calcula la huella SHA-256 de cada archivo al subirlo, así detecta copias idénticas aunque tengan otro nombre o estén en otra cuenta.')}</p>
      {!loading && !data?.length && <Empty icon={<Copy size={40} />} title={t('No hay duplicados')} hint={t('Tu almacenamiento está limpio.')} />}
      <div className="stack">
        {data?.map((g) => (
          <div key={g.sha256} className="card dup">
            <div className="inline">
              {g.files[0].kind === 'image' ? <img className="dup-thumb" src={contentUrl(g.files[0].id)} alt="" /> : <FileIcon kind={g.files[0].kind} size={28} />}
              <div className="grow"><b>{g.files[0].name}</b><div className="small muted">{t('{n} copias', { n: g.files.length })} · {bytes(g.size)} · {t('desperdicia {size}', { size: bytes(g.wastedBytes) })}</div></div>
              <button className="btn" onClick={() => keepOldest([g])}>{t('Quitar copias')}</button>
            </div>
            <ul className="dup-list">
              {g.files.map((f, i) => (
                <li key={f.id}>{i === 0 && <span className="chip ok">{t('original')}</span>} {f.name} <span className="muted small">· {date(f.createdAt)}</span> {f.folderId && <Link to={`/folder/${f.folderId}`} className="small">{t('ver carpeta')}</Link>}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  )
}
