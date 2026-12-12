import { useEffect, useState, type FormEvent } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { ChevronRight, Download, Eye, Lock } from 'lucide-react'
import { ApiError, api, qs } from '../lib/api'
import { bytes, date } from '../lib/format'
import { useI18n } from '../lib/i18n'
import type { Kind } from '../lib/types'
import { FileView, Preview, type Previewable } from '../components/Preview'
import { Logo } from '../components/Layout'
import { FileIcon, FolderGlyph } from '../components/ui'

interface PFile { id: string; name: string; mime: string; kind: Kind; size: number; createdAt: string }
interface Meta {
  type: 'file' | 'folder'; name: string; owner?: string; needsPassword: boolean; allowDownload: boolean; expiresAt: string | null; downloadsLeft: number | null
  file?: PFile; breadcrumbs?: { id: string; name: string }[]; folders?: { id: string; name: string; color: string; icon: string | null; itemCount: number }[]; files?: PFile[]
}

export function PublicPage() {
  const { t, lang, setLang } = useI18n()
  const { token = '' } = useParams()
  const [params] = useSearchParams()
  const embed = params.get('embed') === '1'
  // The unlock key is an httpOnly cookie set by the server; bumping this refetches the metadata.
  const [key, setKey] = useState(0)
  const [folderId, setFolderId] = useState<string | null>(null)
  const [meta, setMeta] = useState<Meta | null>(null)
  const [error, setError] = useState('')
  // Kept apart from `error` (link missing or expired): a wrong password must not hide the file once unlocked.
  const [unlockError, setUnlockError] = useState('')
  const [password, setPassword] = useState('')
  const [preview, setPreview] = useState<number | null>(null)

  useEffect(() => {
    api.get<Meta>(`/public/${token}${qs({ folderId })}`).then((m) => { setError(''); setMeta(m) }).catch((e: ApiError) => setError(e.status === 410 ? t('Este enlace ha caducado.') : t('Este enlace no existe o fue revocado.')))
  }, [token, key, folderId])

  const unlock = async (e: FormEvent) => {
    e.preventDefault()
    setUnlockError('')
    try {
      await api.post(`/public/${token}/unlock`, { password })
      setPassword('')
      setKey((n) => n + 1)
    } catch (err) { setUnlockError((err as Error).message) }
  }
  const src = (f: { id: string }, download: boolean) =>
    `/api/public/${token}/${meta?.type === 'folder' ? `files/${f.id}/` : ''}content${qs({ download: download ? 1 : null })}`

  if (embed && meta?.file) return <div className="embed"><FileView file={meta.file} src={(d) => src(meta.file!, d)} /></div>

  return (
    <div className="public">
      <header className="public-head">
        <a href="/" className="brand"><Logo size={26} /> Confluo</a>
        <button className="link push" onClick={() => setLang(lang === 'es' ? 'en' : 'es')}>{lang === 'es' ? 'EN' : 'ES'}</button>
      </header>
      <main className="public-main">
        {error ? <div className="card center"><h2>{error}</h2></div>
          : !meta ? <div className="spinner" />
          : meta.needsPassword ? (
            <form className="card stack narrow" onSubmit={unlock}>
              <Lock size={32} className="accent" />
              <h2>{t('Este enlace está protegido')}</h2>
              <p className="muted">{t('{owner} compartió «{name}» contigo.', { owner: meta.owner ?? '', name: meta.name })}</p>
              {unlockError && <div className="alert error">{unlockError}</div>}
              <input type="password" placeholder={t('Contraseña')} value={password} onChange={(e) => setPassword(e.target.value)} autoFocus required />
              <button className="btn btn-primary">{t('Desbloquear')}</button>
            </form>
          ) : meta.type === 'file' && meta.file ? (
            <div className="public-file">
              <div className="public-bar">
                <FileIcon kind={meta.file.kind} size={22} />
                <div className="grow"><b>{meta.file.name}</b><div className="small muted">{bytes(meta.file.size)} · {t('compartido por {owner}', { owner: meta.owner ?? '' })} · {date(meta.file.createdAt)}{meta.expiresAt && ` · ${t('caduca')} ${date(meta.expiresAt)}`}</div></div>
                {meta.allowDownload && meta.downloadsLeft !== 0 && <a className="btn btn-primary" href={src(meta.file, true)}><Download size={16} /> {t('Descargar')}{meta.downloadsLeft !== null && ` (${meta.downloadsLeft})`}</a>}
              </div>
              <div className="public-stage"><FileView file={meta.file} src={(d) => src(meta.file!, d)} /></div>
            </div>
          ) : (
            <div className="card stack wide-card">
              <div className="inline">
                <FolderGlyph color="#4f7cff" size={28} />
                <div className="grow"><h2>{meta.name}</h2><div className="small muted">{t('compartido por {owner}', { owner: meta.owner ?? '' })}</div></div>
                {meta.allowDownload && <a className="btn btn-primary" href={`/api/public/${token}/zip`}><Download size={16} /> {t('Descargar todo')}</a>}
              </div>
              <nav className="crumbs">
                {meta.breadcrumbs?.map((c, i) => <span key={c.id}>{i > 0 && <ChevronRight size={14} />}<button className="link" onClick={() => setFolderId(i === 0 ? null : c.id)}>{c.name}</button></span>)}
              </nav>
              <table className="ftable plain">
                <tbody>
                  {meta.folders?.map((f) => <tr key={f.id} onClick={() => setFolderId(f.id)} className="clickable"><td><div className="name-cell"><FolderGlyph color={f.color} icon={f.icon} size={18} /> {f.name}</div></td><td className="muted small num">{(f.itemCount === 1 ? t('1 elemento') : t('{n} elementos', { n: f.itemCount }))}</td><td /></tr>)}
                  {meta.files?.map((f, i) => (
                    <tr key={f.id}>
                      <td><div className="name-cell"><FileIcon kind={f.kind} /> {f.name}</div></td>
                      <td className="muted small num">{bytes(f.size)}</td>
                      <td className="actions">
                        <button className="icon-btn" onClick={() => setPreview(i)} title={t('Vista previa')}><Eye size={16} /></button>
                        {meta.allowDownload && <a className="icon-btn" href={src(f, true)} title={t('Descargar')}><Download size={16} /></a>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!meta.folders?.length && !meta.files?.length && <p className="muted center">{t('Carpeta vacía')}</p>}
            </div>
          )}
      </main>
      {preview !== null && meta?.files && <Preview files={meta.files as Previewable[]} index={preview} onClose={() => setPreview(null)} src={src} />}
    </div>
  )
}
