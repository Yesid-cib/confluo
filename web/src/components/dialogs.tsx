import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { ChevronRight, Copy, Folder as FolderIcon, Home, Link2, Lock, Mail, Trash2, UserPlus } from 'lucide-react'
import { api } from '../lib/api'
import { bus, useToast } from '../lib/app'
import { bytes, date } from '../lib/format'
import { useI18n } from '../lib/i18n'
import type { Account, FileItem, FolderItem, Invite, Share } from '../lib/types'
import { Bar, Field, FolderGlyph, Modal, ProviderIcon, copy } from './ui'

const COLORS = ['#4f7cff', '#22c3a6', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#0ea5e9', '#64748b']
const EMOJI = ['', '📷', '🎬', '🎵', '📄', '💼', '🏠', '✈️', '🎓', '💡', '🔒', '⭐']

export function FolderDialog({ parentId, folder, onClose }: { parentId: string | null; folder?: FolderItem; onClose: () => void }) {
  const { t } = useI18n()
  const toast = useToast()
  const [name, setName] = useState(folder?.name ?? '')
  const [color, setColor] = useState(folder?.color ?? COLORS[0])
  const [icon, setIcon] = useState(folder?.icon ?? '')
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      if (folder) await api.patch(`/folders/${folder.id}`, { name, color, icon })
      else await api.post('/folders', { name, color, icon, parentId })
      bus.emit()
      onClose()
    } catch (err) {
      toast((err as Error).message, 'error')
      setBusy(false)
    }
  }
  return (
    <Modal title={folder ? t('Editar carpeta') : t('Nueva carpeta')} onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <div className="folder-preview"><FolderGlyph color={color} icon={icon} size={44} /></div>
        <Field label={t('Nombre')}><input value={name} onChange={(e) => setName(e.target.value)} required maxLength={255} placeholder={t('Mi carpeta')} /></Field>
        <div className="field"><span>{t('Color')}</span>
          <div className="swatches">{COLORS.map((c) => <button type="button" key={c} className={`swatch ${c === color ? 'on' : ''}`} style={{ background: c }} onClick={() => setColor(c)} aria-label={c} />)}</div>
        </div>
        <div className="field"><span>{t('Icono')}</span>
          <div className="swatches">{EMOJI.map((em) => <button type="button" key={em || 'none'} className={`swatch emoji ${em === icon ? 'on' : ''}`} onClick={() => setIcon(em)}>{em || '∅'}</button>)}</div>
        </div>
        <div className="modal-foot inline"><button type="button" className="btn" onClick={onClose}>{t('Cancelar')}</button><button className="btn btn-primary" disabled={busy || !name.trim()}>{folder ? t('Guardar') : t('Crear')}</button></div>
      </form>
    </Modal>
  )
}

export function RenameDialog({ file, onClose }: { file: FileItem; onClose: () => void }) {
  const { t } = useI18n()
  const toast = useToast()
  const [name, setName] = useState(file.name)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    try {
      await api.patch(`/files/${file.id}`, { name })
      bus.emit()
      onClose()
    } catch (err) { toast((err as Error).message, 'error') }
  }
  return (
    <Modal title={t('Renombrar')} onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <Field label={t('Nombre')}>
          <input value={name} onChange={(e) => setName(e.target.value)} required autoFocus
            onFocus={(e) => { const dot = name.lastIndexOf('.'); e.target.setSelectionRange(0, dot > 0 ? dot : name.length) }} />
        </Field>
        <div className="modal-foot inline"><button type="button" className="btn" onClick={onClose}>{t('Cancelar')}</button><button className="btn btn-primary">{t('Guardar')}</button></div>
      </form>
    </Modal>
  )
}

interface TreeNode { id: string; name: string; parentId: string | null; color: string; icon: string | null }

export function MoveDialog({ fileIds, folderIds, onClose }: { fileIds: string[]; folderIds: string[]; onClose: () => void }) {
  const { t } = useI18n()
  const toast = useToast()
  const [tree, setTree] = useState<TreeNode[]>([])
  const [cwd, setCwd] = useState<string | null>(null)
  useEffect(() => { api.get<TreeNode[]>('/folders/tree').then(setTree).catch(() => undefined) }, [])
  const byId = useMemo(() => new Map(tree.map((f) => [f.id, f])), [tree])
  const blocked = useMemo(() => {
    // A folder cannot be moved into itself or its descendants.
    const out = new Set(folderIds)
    let grew = true
    while (grew) {
      grew = false
      for (const f of tree) if (f.parentId && out.has(f.parentId) && !out.has(f.id)) { out.add(f.id); grew = true }
    }
    return out
  }, [tree, folderIds])
  const path: TreeNode[] = []
  for (let c = cwd ? byId.get(cwd) : undefined; c; c = c.parentId ? byId.get(c.parentId) : undefined) path.unshift(c)
  const children = tree.filter((f) => f.parentId === cwd && !blocked.has(f.id))
  const move = async () => {
    try {
      await api.post('/batch', { action: 'move', fileIds, folderIds, folderId: cwd })
      toast(t('Elementos movidos'))
      bus.emit()
      onClose()
    } catch (err) { toast((err as Error).message, 'error') }
  }
  return (
    <Modal title={t('Mover {n} elemento(s)', { n: fileIds.length + folderIds.length })} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>{t('Cancelar')}</button><button className="btn btn-primary" onClick={move}>{t('Mover aquí')}</button></>}>
      <div className="crumbs small">
        <button className="link" onClick={() => setCwd(null)}><Home size={14} /> {t('Mi unidad')}</button>
        {path.map((p) => <span key={p.id}><ChevronRight size={14} /><button className="link" onClick={() => setCwd(p.id)}>{p.name}</button></span>)}
      </div>
      <div className="picker">
        {children.length === 0 && <p className="muted small pad">{t('Sin subcarpetas')}</p>}
        {children.map((f) => (
          <button key={f.id} className="picker-row" onDoubleClick={() => setCwd(f.id)} onClick={() => setCwd(f.id)}>
            <FolderGlyph color={f.color} icon={f.icon} size={18} /> {f.name} <ChevronRight size={14} className="push" />
          </button>
        ))}
      </div>
    </Modal>
  )
}

export function ShareDialog({ target, onClose }: { target: { type: 'file' | 'folder'; id: string; name: string }; onClose: () => void }) {
  const { t } = useI18n()
  const toast = useToast()
  const [shares, setShares] = useState<Share[]>([])
  const [invites, setInvites] = useState<Invite[]>([])
  const [opts, setOpts] = useState({ password: '', expiresAt: '', maxDownloads: '', allowDownload: true })
  const [showOpts, setShowOpts] = useState(false)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'viewer' | 'editor'>('viewer')
  const load = () => {
    api.get<Share[]>('/shares').then((all) => setShares(all.filter((s) => s.targetId === target.id))).catch(() => undefined)
    api.get<{ sent: Invite[] }>('/invites').then((r) => setInvites(r.sent.filter((i) => i.targetId === target.id))).catch(() => undefined)
  }
  useEffect(load, [target.id])
  const abs = (s: Share) => `${location.origin}${s.url}`
  const create = async () => {
    try {
      const s = await api.post<Share>('/shares', {
        targetType: target.type, targetId: target.id, password: opts.password || undefined,
        expiresAt: opts.expiresAt ? new Date(`${opts.expiresAt}T23:59:59`).toISOString() : undefined,
        maxDownloads: opts.maxDownloads || undefined, allowDownload: opts.allowDownload,
      })
      await copy(abs(s))
      toast(t('Enlace creado y copiado'))
      setOpts({ password: '', expiresAt: '', maxDownloads: '', allowDownload: true })
      setShowOpts(false)
      load(); bus.emit()
    } catch (err) { toast((err as Error).message, 'error') }
  }
  const revoke = async (id: string) => { await api.del(`/shares/${id}`); load(); bus.emit() }
  const invite = async (e: FormEvent) => {
    e.preventDefault()
    try {
      await api.post('/invites', { email, role, targetType: target.type, targetId: target.id })
      toast(t('Invitación enviada'))
      setEmail('')
      load()
    } catch (err) { toast((err as Error).message, 'error') }
  }
  return (
    <Modal title={<>{t('Compartir')} <span className="muted">· {target.name}</span></>} onClose={onClose} wide>
      <section className="stack">
        <h3 className="section-title"><Link2 size={16} /> {t('Enlaces públicos')}</h3>
        {shares.map((s) => (
          <div className="share-row" key={s.id}>
            <input readOnly value={abs(s)} onFocus={(e) => e.target.select()} />
            <button className="icon-btn" title={t('Copiar')} onClick={() => copy(abs(s)).then(() => toast(t('Copiado')))}><Copy size={16} /></button>
            <button className="icon-btn danger" title={t('Revocar')} onClick={() => revoke(s.id)}><Trash2 size={16} /></button>
            <div className="share-meta small muted">
              {s.hasPassword && <span className="chip"><Lock size={12} /> {t('Contraseña')}</span>}
              {s.expiresAt && <span className="chip">{t('Expira')} {date(s.expiresAt)}</span>}
              {s.maxDownloads !== null && <span className="chip">{s.downloadCount}/{s.maxDownloads} {t('descargas')}</span>}
              {!s.allowDownload && <span className="chip">{t('Solo ver')}</span>}
              <span>{(s.viewCount === 1 ? t('1 visita') : t('{n} visitas', { n: s.viewCount }))}</span>
              {target.type === 'file' && <button className="link" onClick={() => copy(`<iframe src="${abs(s)}?embed=1" width="640" height="400" style="border:0" allowfullscreen></iframe>`).then(() => toast(t('Código de inserción copiado')))}>{t('Copiar código embed')}</button>}
            </div>
          </div>
        ))}
        {showOpts ? (
          <div className="card soft stack">
            <div className="grid2">
              <Field label={t('Contraseña (opcional)')} hint={t('Mínimo 8 caracteres')}><input type="password" minLength={8} value={opts.password} onChange={(e) => setOpts({ ...opts, password: e.target.value })} autoComplete="new-password" /></Field>
              <Field label={t('Caduca el (opcional)')}><input type="date" value={opts.expiresAt} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setOpts({ ...opts, expiresAt: e.target.value })} /></Field>
              <Field label={t('Límite de descargas (opcional)')}><input type="number" min={1} value={opts.maxDownloads} onChange={(e) => setOpts({ ...opts, maxDownloads: e.target.value })} /></Field>
              <label className="check"><input type="checkbox" checked={opts.allowDownload} onChange={(e) => setOpts({ ...opts, allowDownload: e.target.checked })} /> {t('Permitir descargar')}</label>
            </div>
            <div className="inline"><button className="btn" onClick={() => setShowOpts(false)}>{t('Cancelar')}</button><button className="btn btn-primary" onClick={create}>{t('Crear enlace')}</button></div>
          </div>
        ) : (
          <div className="inline"><button className="btn btn-primary" onClick={create}><Link2 size={16} /> {t('Crear enlace rápido')}</button><button className="btn" onClick={() => setShowOpts(true)}>{t('Enlace con opciones…')}</button></div>
        )}
      </section>
      <hr />
      <section className="stack">
        <h3 className="section-title"><UserPlus size={16} /> {t('Invitar personas')}</h3>
        <form className="inline" onSubmit={invite}>
          <input type="email" placeholder="correo@ejemplo.com" value={email} onChange={(e) => setEmail(e.target.value)} required className="grow" />
          <select value={role} onChange={(e) => setRole(e.target.value as 'viewer' | 'editor')}>
            <option value="viewer">{t('Lector')}</option>
            <option value="editor">{t('Editor')}</option>
          </select>
          <button className="btn btn-primary"><Mail size={16} /> {t('Invitar')}</button>
        </form>
        {invites.map((i) => (
          <div className="list-row" key={i.id}>
            <span className="avatar sm">{i.email[0].toUpperCase()}</span>
            <span className="grow">{i.email}<br /><small className="muted">{i.role === 'editor' ? t('Editor') : t('Lector')} · {i.status === 'accepted' ? t('Aceptada') : i.status === 'pending' ? t('Pendiente') : t('Rechazada')}</small></span>
            <button className="icon-btn danger" onClick={async () => { await api.del(`/invites/${i.id}`); load() }} title={t('Quitar acceso')}><Trash2 size={16} /></button>
          </div>
        ))}
      </section>
    </Modal>
  )
}

export function TransferDialog({ file, onClose }: { file: FileItem; onClose: () => void }) {
  const { t } = useI18n()
  const toast = useToast()
  const [accounts, setAccounts] = useState<Account[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => { api.get<Account[]>('/accounts').then(setAccounts) }, [])
  const go = async (a: Account) => {
    setBusy(a.id)
    try {
      await api.post(`/files/${file.id}/transfer`, { accountId: a.id })
      toast(t('"{name}" ahora está en {acc}', { name: file.name, acc: a.label }))
      bus.emit()
      onClose()
    } catch (err) { toast((err as Error).message, 'error'); setBusy(null) }
  }
  return (
    <Modal title={t('Mover a otra cuenta')} onClose={onClose}>
      <p className="muted small">{t('El archivo se copia directamente entre proveedores y después se borra del origen. Tamaño: {size}', { size: bytes(file.size) })}</p>
      <div className="stack">
        {accounts.map((a) => {
          const fits = a.availableBytes === null || a.availableBytes >= file.size
          const current = a.id === file.accountId
          return (
            <button key={a.id} className="account-pick" disabled={current || !fits || !!busy || a.readOnly} onClick={() => go(a)}>
              <ProviderIcon provider={a.provider} />
              <span className="grow left">
                <b>{a.label}</b> {current && <span className="chip">{t('actual')}</span>}
                <Bar used={a.usedBytes} total={a.totalBytes} />
                <small className="muted">{t('{free} libres', { free: a.availableBytes === null ? '∞' : bytes(a.availableBytes) })}</small>
              </span>
              {busy === a.id && <span className="spinner" />}
            </button>
          )
        })}
      </div>
    </Modal>
  )
}

export function ConfirmDialog({ title, text, confirm, danger, onConfirm, onClose }: { title: string; text: string; confirm: string; danger?: boolean; onConfirm: () => Promise<void> | void; onClose: () => void }) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  return (
    <Modal title={title} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>{t('Cancelar')}</button><button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy} onClick={async () => { setBusy(true); try { await onConfirm(); onClose() } finally { setBusy(false) } }}>{confirm}</button></>}>
      <p>{text}</p>
    </Modal>
  )
}

export { FolderIcon }
