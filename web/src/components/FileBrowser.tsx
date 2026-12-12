import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as RMouseEvent, type ReactNode } from 'react'
import { ArrowDownUp, ArrowRightLeft, CheckSquare, Copy, Download, Eye, FolderInput, FolderPlus, Info, LayoutGrid, List, Pencil, RotateCcw, Share2, Star, Trash2, Upload, X } from 'lucide-react'
import { api, contentUrl, triggerDownload } from '../lib/api'
import { bus, useToast } from '../lib/app'
import { ALPHABET, ago, bytes, compareNames, letterOf } from '../lib/format'
import { useI18n } from '../lib/i18n'
import type { FileItem, FolderItem, Role } from '../lib/types'
import { useUploads } from '../lib/uploads'
import { ConfirmDialog, FolderDialog, MoveDialog, RenameDialog, ShareDialog, TransferDialog } from './dialogs'
import { DetailsPanel } from './DetailsPanel'
import { Preview } from './Preview'
import { FileIcon, FolderGlyph, StorageTag } from './ui'

export type Mode = 'drive' | 'recent' | 'starred' | 'trash' | 'search' | 'shared'
type Item = { type: 'folder'; item: FolderItem } | { type: 'file'; item: FileItem }
type Sort = 'name' | 'date' | 'size'

interface Props {
  mode: Mode
  folders: FolderItem[]
  files: FileItem[]
  role: Role
  folderId: string | null
  onOpenFolder: (id: string) => void
  empty: ReactNode
  loading?: boolean
}

const keyOf = (i: Item) => `${i.type}:${i.item.id}`

export function FileBrowser({ mode, folders, files, role, folderId, onOpenFolder, empty, loading }: Props) {
  const { t } = useI18n()
  const toast = useToast()
  const { enqueue } = useUploads()
  const [view, setView] = useState<'list' | 'grid'>(() => (localStorage.getItem('confluo.view') as 'grid') || 'list')
  // Alphabetical (A→Z) is the default order and is remembered between visits.
  const [sort, setSort] = useState<{ by: Sort; dir: 1 | -1 }>(() => {
    try { const saved = JSON.parse(localStorage.getItem('confluo.sort') ?? ''); if (saved?.by) return saved } catch { /* default */ }
    return { by: 'name', dir: 1 }
  })
  useEffect(() => localStorage.setItem('confluo.sort', JSON.stringify(sort)), [sort])
  const chrono = mode === 'recent' || mode === 'trash'
  const grouped = !chrono && sort.by === 'name' && view === 'list'
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; target: Item | null } | null>(null)
  const [dialog, setDialog] = useState<ReactNode>(null)
  const [preview, setPreview] = useState<number | null>(null)
  const [details, setDetails] = useState<string | null>(null)
  const [dropping, setDropping] = useState(false)
  const [dragOver, setDragOver] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const dirInput = useRef<HTMLInputElement>(null)
  const canEdit = role === 'owner' || role === 'editor'
  const isOwner = role === 'owner'
  const trash = mode === 'trash'

  useEffect(() => localStorage.setItem('confluo.view', view), [view])
  useEffect(() => { setSelected(new Set()); setDetails(null) }, [folderId, mode])

  const sortedFiles = useMemo(() => {
    if (chrono) return files
    const arr = [...files]
    arr.sort((a, b) => {
      const v = sort.by === 'name' ? compareNames(a.name, b.name) : sort.by === 'size' ? a.size - b.size : a.createdAt.localeCompare(b.createdAt)
      return v * sort.dir || compareNames(a.name, b.name)
    })
    return arr
  }, [files, sort, chrono])
  const sortedFolders = useMemo(() => {
    if (chrono) return folders
    const dir = sort.by === 'name' ? sort.dir : 1
    return [...folders].sort((a, b) => compareNames(a.name, b.name) * dir)
  }, [folders, sort, chrono])
  const items: Item[] = useMemo(() => [
    ...sortedFolders.map((f) => ({ type: 'folder' as const, item: f })),
    ...sortedFiles.map((f) => ({ type: 'file' as const, item: f })),
  ], [sortedFolders, sortedFiles])
  // Rows with alphabetical section headers (folders first, then files by letter).
  const rows = useMemo(() => {
    const out: ({ header: string; id?: string } | Item)[] = []
    if (!grouped) return items
    if (sortedFolders.length && sortedFiles.length) out.push({ header: t('Carpetas') })
    out.push(...items.filter((i) => i.type === 'folder'))
    let last = ''
    for (const it of items.filter((i) => i.type === 'file')) {
      const l = letterOf(it.item.name)
      if (l !== last) { out.push({ header: l, id: `az-${l}` }); last = l }
      out.push(it)
    }
    return out
  }, [items, grouped, sortedFolders.length, sortedFiles.length, t])
  const presentLetters = useMemo(() => new Set(sortedFiles.map((f) => letterOf(f.name))), [sortedFiles])
  const jumpTo = (l: string) => document.getElementById(`az-${l}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  const selItems = items.filter((i) => selected.has(keyOf(i)))
  const selFiles = selItems.filter((i) => i.type === 'file').map((i) => i.item.id)
  const selFolders = selItems.filter((i) => i.type === 'folder').map((i) => i.item.id)
  const close = useCallback(() => setDialog(null), [])

  /* ---------- Selection ---------- */
  const clickItem = (e: RMouseEvent, it: Item) => {
    const k = keyOf(it)
    if (e.shiftKey && anchor) {
      const a = items.findIndex((x) => keyOf(x) === anchor)
      const b = items.findIndex((x) => keyOf(x) === k)
      const [lo, hi] = a < b ? [a, b] : [b, a]
      setSelected(new Set(items.slice(lo, hi + 1).map(keyOf)))
      return
    }
    if (e.metaKey || e.ctrlKey) {
      const next = new Set(selected)
      if (next.has(k)) next.delete(k)
      else next.add(k)
      setSelected(next)
    } else setSelected(new Set([k]))
    setAnchor(k)
  }
  const toggle = (it: Item) => {
    const next = new Set(selected)
    const k = keyOf(it)
    if (next.has(k)) next.delete(k)
    else next.add(k)
    setSelected(next)
    setAnchor(k)
  }

  const previewables = sortedFiles
  const open = (it: Item) => {
    if (trash) return
    if (it.type === 'folder') onOpenFolder(it.item.id)
    else setPreview(previewables.findIndex((f) => f.id === it.item.id))
  }

  /* ---------- Actions ---------- */
  const batch = async (action: string, fileIds = selFiles, folderIds = selFolders, msg?: string) => {
    try {
      const r = await api.post<{ errors: string[] }>('/batch', { action, fileIds, folderIds })
      if (r.errors?.length) toast(r.errors.join('\n'), 'error')
      else if (msg) toast(msg, 'ok', action === 'trash' ? { label: t('Deshacer'), run: () => api.post('/batch', { action: 'restore', fileIds, folderIds }).then(bus.emit) } : undefined)
      setSelected(new Set())
      bus.emit()
    } catch (e) { toast((e as Error).message, 'error') }
  }
  const zip = async (fileIds: string[], folderIds: string[]) => {
    if (fileIds.length === 1 && !folderIds.length) return triggerDownload(contentUrl(fileIds[0], true))
    try {
      const r = await api.post<{ url: string }>('/zip', { fileIds, folderIds })
      triggerDownload(r.url)
    } catch (e) { toast((e as Error).message, 'error') }
  }
  const copyFile = async (f: FileItem) => {
    try { await api.post(`/files/${f.id}/copy`); toast(t('Copia creada')); bus.emit() } catch (e) { toast((e as Error).message, 'error') }
  }

  const itemActions = (it: Item): ({ icon: typeof Eye; label: string; run: () => void; danger?: boolean } | null)[] => {
    const ids: [string[], string[]] = selected.has(keyOf(it)) && selected.size > 1 ? [selFiles, selFolders] : it.type === 'file' ? [[it.item.id], []] : [[], [it.item.id]]
    const multi = ids[0].length + ids[1].length > 1
    if (trash) return [
      { icon: RotateCcw, label: t('Restaurar'), run: () => batch('restore', ids[0], ids[1], t('Restaurado')) },
      { icon: Trash2, label: t('Eliminar para siempre'), danger: true, run: () => setDialog(<ConfirmDialog title={t('Eliminar para siempre')} text={t('Los archivos se borrarán de su proveedor de almacenamiento. Esta acción no se puede deshacer.')} confirm={t('Eliminar')} danger onConfirm={() => batch('delete', ids[0], ids[1], t('Eliminado'))} onClose={close} />) },
    ]
    const owner = it.item.ownerId && (isOwner || (it.type === 'file' ? !it.item.sharedRole : !it.item.sharedRole)) && mode !== 'shared'
    if (it.type === 'folder') {
      const f = it.item
      return [
        !multi ? { icon: Eye, label: t('Abrir'), run: () => onOpenFolder(f.id) } : null,
        { icon: Download, label: t('Descargar ZIP'), run: () => zip(ids[0], ids[1]) },
        !multi && owner ? { icon: Share2, label: t('Compartir'), run: () => setDialog(<ShareDialog target={{ type: 'folder', id: f.id, name: f.name }} onClose={close} />) } : null,
        !multi && canEdit ? { icon: Pencil, label: t('Editar'), run: () => setDialog(<FolderDialog parentId={f.parentId} folder={f} onClose={close} />) } : null,
        owner ? { icon: FolderInput, label: t('Mover'), run: () => setDialog(<MoveDialog fileIds={ids[0]} folderIds={ids[1]} onClose={close} />) } : null,
        owner ? { icon: Star, label: f.starred && !multi ? t('Quitar de destacados') : t('Destacar'), run: () => batch(f.starred && !multi ? 'unstar' : 'star', ids[0], ids[1]) } : null,
        owner ? { icon: Trash2, label: t('Mover a la papelera'), danger: true, run: () => batch('trash', ids[0], ids[1], t('Movido a la papelera')) } : null,
      ]
    }
    const f = it.item
    return [
      !multi ? { icon: Eye, label: t('Vista previa'), run: () => open(it) } : null,
      { icon: Download, label: multi ? t('Descargar ZIP') : t('Descargar'), run: () => zip(ids[0], ids[1]) },
      !multi && owner ? { icon: Share2, label: t('Compartir'), run: () => setDialog(<ShareDialog target={{ type: 'file', id: f.id, name: f.name }} onClose={close} />) } : null,
      !multi && canEdit ? { icon: Pencil, label: t('Renombrar'), run: () => setDialog(<RenameDialog file={f} onClose={close} />) } : null,
      owner ? { icon: FolderInput, label: t('Mover'), run: () => setDialog(<MoveDialog fileIds={ids[0]} folderIds={ids[1]} onClose={close} />) } : null,
      !multi && owner ? { icon: ArrowRightLeft, label: t('Cambiar de cuenta'), run: () => setDialog(<TransferDialog file={f} onClose={close} />) } : null,
      !multi ? { icon: Copy, label: owner ? t('Hacer una copia') : t('Copiar a mi unidad'), run: () => copyFile(f) } : null,
      owner ? { icon: Star, label: f.starred && !multi ? t('Quitar de destacados') : t('Destacar'), run: () => batch(f.starred && !multi ? 'unstar' : 'star', ids[0], ids[1]) } : null,
      !multi ? { icon: Info, label: t('Detalles'), run: () => setDetails(f.id) } : null,
      owner ? { icon: Trash2, label: t('Mover a la papelera'), danger: true, run: () => batch('trash', ids[0], ids[1], t('Movido a la papelera')) } : null,
    ]
  }

  /* ---------- Keyboard ---------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, .modal, .preview')) return
      if (e.key === 'Escape') { setSelected(new Set()); setMenu(null) }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); setSelected(new Set(items.map(keyOf))) }
      if (e.key === 'Delete' && selected.size && isOwner && !trash) batch('trash', selFiles, selFolders, t('Movido a la papelera'))
      if (e.key === 'Enter' && selItems.length === 1) open(selItems[0])
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  /* ---------- Drag & drop ---------- */
  const onDragStartItem = (e: DragEvent, it: Item) => {
    if (!isOwner || trash) return
    const k = keyOf(it)
    const set = selected.has(k) ? selected : new Set([k])
    if (!selected.has(k)) setSelected(set)
    e.dataTransfer.setData('application/x-confluo', JSON.stringify([...set]))
    e.dataTransfer.effectAllowed = 'move'
  }
  const dropOnFolder = async (e: DragEvent, folder: FolderItem) => {
    e.preventDefault()
    e.stopPropagation()
    setDragOver(null)
    setDropping(false)
    const raw = e.dataTransfer.getData('application/x-confluo')
    if (raw) {
      const keys: string[] = JSON.parse(raw)
      const fIds = keys.filter((k) => k.startsWith('file:')).map((k) => k.slice(5))
      const dIds = keys.filter((k) => k.startsWith('folder:')).map((k) => k.slice(7)).filter((id) => id !== folder.id)
      if (!fIds.length && !dIds.length) return
      try {
        await api.post('/batch', { action: 'move', fileIds: fIds, folderIds: dIds, folderId: folder.id })
        toast(t('Movido a "{name}"', { name: folder.name }))
        setSelected(new Set())
        bus.emit()
      } catch (err) { toast((err as Error).message, 'error') }
    } else if (e.dataTransfer.files.length) {
      enqueue([...e.dataTransfer.files], folder.id)
    }
  }
  const acceptsUpload = canEdit && (mode === 'drive')
  const onDragOverArea = (e: DragEvent) => {
    if (!acceptsUpload || !e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    setDropping(true)
  }
  const onDropArea = (e: DragEvent) => {
    e.preventDefault()
    setDropping(false)
    if (acceptsUpload && e.dataTransfer.files.length) enqueue([...e.dataTransfer.files], folderId)
  }

  const onContext = (e: RMouseEvent, target: Item | null) => {
    e.preventDefault()
    e.stopPropagation()
    if (target && !selected.has(keyOf(target))) setSelected(new Set([keyOf(target)]))
    if (!target && !acceptsUpload) return
    setMenu({ x: Math.min(e.clientX, window.innerWidth - 240), y: Math.min(e.clientY, window.innerHeight - 380), target })
  }
  useEffect(() => {
    if (!menu) return
    const closeMenu = () => setMenu(null)
    window.addEventListener('click', closeMenu)
    window.addEventListener('scroll', closeMenu, true)
    return () => { window.removeEventListener('click', closeMenu); window.removeEventListener('scroll', closeMenu, true) }
  }, [menu])

  const detailsFile = details ? files.find((f) => f.id === details) : null
  const sortBtn = (by: Sort, label: string) => (
    <button className={`th-btn ${sort.by === by ? 'on' : ''}`} onClick={() => setSort((s) => ({ by, dir: s.by === by ? (s.dir === 1 ? -1 : 1) : by === 'name' ? 1 : -1 }))}>
      {label} {sort.by === by && (sort.dir === 1 ? '↑' : '↓')}
    </button>
  )

  return (
    <div className={`browser ${detailsFile ? 'with-details' : ''}`}>
      <div className="toolbar">
        {selected.size > 0 ? (
          <div className="selbar">
            <button className="icon-btn" onClick={() => setSelected(new Set())} title={t('Quitar selección')}><X size={18} /></button>
            <b>{t('{n} seleccionado(s)', { n: selected.size })}</b>
            {trash ? (
              <>
                <button className="btn" onClick={() => batch('restore', selFiles, selFolders, t('Restaurado'))}><RotateCcw size={16} /> {t('Restaurar')}</button>
                <button className="btn btn-danger" onClick={() => itemActions(selItems[0])[1]?.run()}><Trash2 size={16} /> {t('Eliminar para siempre')}</button>
              </>
            ) : (
              <>
                <button className="btn" onClick={() => zip(selFiles, selFolders)}><Download size={16} /> <span className="hide-mobile">{t('Descargar')}</span></button>
                {isOwner && mode !== 'shared' && <button className="btn" onClick={() => setDialog(<MoveDialog fileIds={selFiles} folderIds={selFolders} onClose={close} />)}><FolderInput size={16} /> <span className="hide-mobile">{t('Mover')}</span></button>}
                {isOwner && mode !== 'shared' && <button className="btn" onClick={() => batch('star')}><Star size={16} /></button>}
                {isOwner && mode !== 'shared' && <button className="btn btn-danger-soft" onClick={() => batch('trash', selFiles, selFolders, t('Movido a la papelera'))}><Trash2 size={16} /></button>}
              </>
            )}
          </div>
        ) : (
          <div className="inline">
            {acceptsUpload && (
              <>
                <button className="btn btn-primary" onClick={() => fileInput.current?.click()}><Upload size={16} /> {t('Subir')}</button>
                <button className="btn" onClick={() => setDialog(<FolderDialog parentId={folderId} onClose={close} />)}><FolderPlus size={16} /> <span className="hide-mobile">{t('Nueva carpeta')}</span></button>
              </>
            )}
            {items.length > 0 && <button className="btn btn-ghost hide-mobile" onClick={() => setSelected(new Set(items.map(keyOf)))}><CheckSquare size={16} /> {t('Seleccionar todo')}</button>}
          </div>
        )}
        <div className="inline push">
          {!chrono && (
            <select className="compact" value={`${sort.by}:${sort.dir}`} onChange={(e) => { const [by, dir] = e.target.value.split(':'); setSort({ by: by as Sort, dir: Number(dir) as 1 | -1 }) }} aria-label={t('Ordenar')}>
              <option value="name:1">{t('Alfabético A → Z')}</option><option value="name:-1">{t('Alfabético Z → A')}</option>
              <option value="date:-1">{t('Más recientes')}</option><option value="date:1">{t('Más antiguos')}</option>
              <option value="size:-1">{t('Más grandes')}</option><option value="size:1">{t('Más pequeños')}</option>
            </select>
          )}
          <div className="segmented">
            <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')} title={t('Lista')}><List size={16} /></button>
            <button className={view === 'grid' ? 'on' : ''} onClick={() => setView('grid')} title={t('Cuadrícula')}><LayoutGrid size={16} /></button>
          </div>
        </div>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { enqueue([...(e.target.files ?? [])], folderId); e.target.value = '' }} />
        <input ref={dirInput} type="file" multiple hidden {...{ webkitdirectory: '' }} onChange={(e) => { enqueue([...(e.target.files ?? [])], folderId); e.target.value = '' }} />
      </div>

      {grouped && sortedFiles.length > 0 && (
        <nav className="az-bar" aria-label={t('Índice alfabético')}>
          {(sort.dir === 1 ? ALPHABET : [...ALPHABET].reverse()).map((l) => (
            <button key={l} disabled={!presentLetters.has(l)} onClick={() => jumpTo(l)} title={presentLetters.has(l) ? t('Ir a {l}', { l }) : undefined}>{l}</button>
          ))}
        </nav>
      )}

      <div className={`drop-area ${dropping ? 'dropping' : ''}`} onDragOver={onDragOverArea} onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropping(false)} onDrop={onDropArea}
        onContextMenu={(e) => onContext(e, null)} onClick={(e) => e.target === e.currentTarget && setSelected(new Set())}>
        {dropping && <div className="drop-hint"><Upload size={36} /><b>{t('Suelta para subir aquí')}</b></div>}
        {loading && !items.length ? <div className="skeleton-list">{Array.from({ length: 6 }, (_, i) => <div key={i} className="skeleton" />)}</div>
          : !items.length ? empty
          : view === 'list' ? (
            <table className="ftable">
              <thead>
                <tr>
                  <th className="col-check" />
                  <th>{chrono ? t('Nombre') : sortBtn('name', t('Nombre (A–Z)'))}</th>
                  <th className="num hide-mobile">{chrono ? t('Tamaño') : sortBtn('size', t('Tamaño'))}</th>
                  <th className="col-tag">{chrono ? t('Cuenta y hora') : sortBtn('date', t('Cuenta y hora'))}</th>
                  <th className="col-act" />
                </tr>
              </thead>
              <tbody>
                {rows.map((it) => {
                  if ('header' in it) return <tr key={`h-${it.header}`} id={it.id} className="group-row"><td colSpan={5}>{it.header}</td></tr>
                  const k = keyOf(it)
                  const sel = selected.has(k)
                  return (
                    <tr key={k} className={`${sel ? 'selected' : ''} ${dragOver === k ? 'drag-over' : ''}`} draggable={isOwner && !trash}
                      onDragStart={(e) => onDragStartItem(e, it)}
                      onDragOver={it.type === 'folder' && !trash ? (e) => { e.preventDefault(); setDragOver(k) } : undefined}
                      onDragLeave={it.type === 'folder' ? () => setDragOver(null) : undefined}
                      onDrop={it.type === 'folder' && !trash ? (e) => dropOnFolder(e, it.item as FolderItem) : undefined}
                      onClick={(e) => clickItem(e, it)} onDoubleClick={() => open(it)} onContextMenu={(e) => onContext(e, it)}>
                      <td className="col-check"><input type="checkbox" checked={sel} onChange={() => toggle(it)} onClick={(e) => e.stopPropagation()} aria-label={t('Seleccionar')} /></td>
                      <td>
                        <div className="name-cell">
                          {it.type === 'folder' ? <FolderGlyph color={it.item.color} icon={it.item.icon} size={20} /> : <FileIcon kind={it.item.kind} size={20} />}
                          <span className="name">{it.item.name}</span>
                          {it.item.starred && <Star size={13} className="star" fill="currentColor" />}
                          {it.type === 'file' && it.item.shared && <Share2 size={13} className="muted" />}
                          {it.type === 'file' && it.item.tags.slice(0, 3).map((tg) => <span key={tg} className="tag hide-mobile">#{tg}</span>)}
                          {it.item.ownerName && <span className="chip small">{it.item.ownerName} · {it.item.sharedRole === 'editor' ? t('Editor') : t('Lector')}</span>}
                        </div>
                        {(trash || mode === 'recent' || (it.type === 'file' && it.item.path)) && (
                          <div className="sub small muted">
                            {trash ? `${t('Eliminado')} ${ago(it.item.deletedAt)}` : mode === 'recent' && it.type === 'file' ? `${t('Abierto')} ${ago(it.item.openedAt ?? it.item.createdAt)}` : it.type === 'file' ? `${t('Mi unidad')} / ${it.item.path}` : ''}
                          </div>
                        )}
                      </td>
                      <td className="num muted hide-mobile">{it.type === 'file' ? bytes(it.item.size) : '—'}</td>
                      <td className="col-tag">
                        {it.type === 'file'
                          ? <StorageTag accountId={it.item.accountId} label={it.item.accountLabel} provider={it.item.provider} at={it.item.createdAt} />
                          : <span className="muted small">{t('Carpeta')} · {(it.item.itemCount === 1 ? t('1 elemento') : t('{n} elementos', { n: it.item.itemCount }))}</span>}
                      </td>
                      <td className="col-act"><button className="icon-btn" onClick={(e) => { e.stopPropagation(); onContext(e, it) }} aria-label={t('Acciones')}>⋯</button></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <div className="tiles">
              {items.map((it) => {
                const k = keyOf(it)
                const sel = selected.has(k)
                return (
                  <div key={k} className={`tile ${sel ? 'selected' : ''} ${dragOver === k ? 'drag-over' : ''} ${it.type}`} draggable={isOwner && !trash}
                    onDragStart={(e) => onDragStartItem(e, it)}
                    onDragOver={it.type === 'folder' && !trash ? (e) => { e.preventDefault(); setDragOver(k) } : undefined}
                    onDragLeave={it.type === 'folder' ? () => setDragOver(null) : undefined}
                    onDrop={it.type === 'folder' && !trash ? (e) => dropOnFolder(e, it.item as FolderItem) : undefined}
                    onClick={(e) => clickItem(e, it)} onDoubleClick={() => open(it)} onContextMenu={(e) => onContext(e, it)} tabIndex={0}>
                    <input type="checkbox" className="tile-check" checked={sel} onChange={() => toggle(it)} onClick={(e) => e.stopPropagation()} aria-label={t('Seleccionar')} />
                    <div className="thumb">
                      {it.type === 'folder' ? <FolderGlyph color={it.item.color} icon={it.item.icon} size={56} />
                        : it.item.kind === 'image' && !trash ? <img src={contentUrl(it.item.id)} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none' }} />
                        : <FileIcon kind={it.item.kind} size={48} />}
                    </div>
                    <div className="tile-name" title={it.item.name}>{it.item.starred && <Star size={12} className="star" fill="currentColor" />} {it.item.name}</div>
                    {it.type === 'file'
                      ? <><div className="small muted">{bytes(it.item.size)}</div><StorageTag accountId={it.item.accountId} label={it.item.accountLabel} provider={it.item.provider} at={it.item.createdAt} compact /></>
                      : <div className="small muted">{(it.item.itemCount === 1 ? t('1 elemento') : t('{n} elementos', { n: it.item.itemCount }))}</div>}
                  </div>
                )
              })}
            </div>
          )}
      </div>

      {menu && (
        <div className="menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()} role="menu">
          {menu.target ? itemActions(menu.target).flatMap((a) => (a ? [a] : [])).map((a) => (
            <button key={a.label} className={a.danger ? 'danger' : ''} onClick={() => { setMenu(null); a.run() }} role="menuitem"><a.icon size={16} /> {a.label}</button>
          )) : (
            <>
              <button onClick={() => { setMenu(null); setDialog(<FolderDialog parentId={folderId} onClose={close} />) }}><FolderPlus size={16} /> {t('Nueva carpeta')}</button>
              <button onClick={() => { setMenu(null); fileInput.current?.click() }}><Upload size={16} /> {t('Subir archivos')}</button>
              <button onClick={() => { setMenu(null); dirInput.current?.click() }}><FolderInput size={16} /> {t('Subir carpeta')}</button>
              <button onClick={() => { setMenu(null); setSort((s) => ({ by: 'name', dir: s.dir === 1 ? -1 : 1 })) }}><ArrowDownUp size={16} /> {t('Ordenar por nombre')}</button>
            </>
          )}
        </div>
      )}
      {detailsFile && <DetailsPanel file={detailsFile} onClose={() => setDetails(null)} canEdit={canEdit} />}
      {preview !== null && preview >= 0 && <Preview files={previewables} index={preview} onClose={() => setPreview(null)} src={(f, d) => contentUrl(f.id, d)} />}
      {dialog}
    </div>
  )
}
