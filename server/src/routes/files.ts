import { ZipArchive } from 'archiver'
import { Router } from 'express'
import { all, logActivity, now, one, run, tx } from '../db.js'
import { newId } from '../lib/crypto.js'
import { HttpError, badRequest, contentDisposition, forbidden, h, optId, ids, notFound, optNum, q, safeName, str } from '../lib/http.js'
import type { AuthUser } from '../lib/auth.js'
import { ancestors, descendantFolderIds, loadFile, loadFolder, type FileRow, type FolderRow } from '../services/access.js'
import { getAccount } from '../services/accounts.js'
import { fileView, folderView, openContent, purgeFile, sendFile, storeFile, transferFile } from '../services/files.js'
import { FILE_KINDS, kindOf } from '../services/routing.js'
import { guessMime } from './accounts.js'
import { driverFor, type AccountRow } from '../drivers/index.js'
import type { Readable } from 'node:stream'

export const filesRouter = Router()
export const foldersRouter = Router()

const crumbs = (folderId: string | null) => ancestors(folderId).reverse().map((f) => ({ id: f.id, name: f.name }))

/* ---------------- Browse ---------------- */

filesRouter.get('/browse', h((req, res) => {
  const user = req.user!
  const folderId = q(req.query.folderId) || null
  const sort = sortClause(q(req.query.sort), q(req.query.order))
  if (!folderId) {
    const folders = all<FolderRow>(`SELECT * FROM folders WHERE user_id = ? AND parent_id IS NULL AND deleted_at IS NULL ORDER BY name COLLATE NOCASE`, [user.id])
    const files = all<FileRow>(`SELECT * FROM files WHERE user_id = ? AND folder_id IS NULL AND deleted_at IS NULL ORDER BY ${sort}`, [user.id])
    return res.json({ folder: null, role: 'owner', breadcrumbs: [], folders: folders.map((f) => folderView(f)), files: files.map((f) => fileView(f, {}, req.user!.id)) })
  }
  const { folder, role } = loadFolder(user, folderId)
  const folders = all<FolderRow>(`SELECT * FROM folders WHERE parent_id = ? AND deleted_at IS NULL ORDER BY name COLLATE NOCASE`, [folder.id])
  const files = all<FileRow>(`SELECT * FROM files WHERE folder_id = ? AND deleted_at IS NULL ORDER BY ${sort}`, [folder.id])
  // Shared users only see the path from the shared root downwards.
  let path = crumbs(folder.id)
  if (role !== 'owner') {
    const idx = path.findIndex((c) => one(`SELECT 1 FROM invites WHERE owner_id = ? AND email = ? AND target_type='folder' AND target_id = ? AND status='accepted'`, [folder.user_id, user.email, c.id]))
    path = path.slice(Math.max(0, idx))
  }
  res.json({ folder: folderView(folder), role, breadcrumbs: path, folders: folders.map((f) => folderView(f)), files: files.map((f) => fileView(f, {}, req.user!.id)) })
}))

function sortClause(sort?: string, order?: string) {
  const dir = order === 'asc' ? 'ASC' : 'DESC'
  switch (sort) {
    case 'name': return `name COLLATE NOCASE ${order === 'desc' ? 'DESC' : 'ASC'}`
    case 'size': return `size ${dir}`
    case 'type': return `mime ${dir}, name COLLATE NOCASE`
    default: return `created_at ${dir}`
  }
}

/** Flat listings: recent, starred, trash, search with filters. */
filesRouter.get('/files', h((req, res) => {
  const user = req.user!
  const view = q(req.query.view) ?? 'search'
  const where: string[] = ['f.user_id = @uid']
  const p: Record<string, any> = { uid: user.id }
  let folders: FolderRow[] = []

  if (view === 'trash') {
    where.push('f.deleted_at IS NOT NULL')
    // Only show files whose folder is not itself in the trash (those come back with the folder).
    where.push('(f.folder_id IS NULL OR NOT EXISTS (SELECT 1 FROM folders d WHERE d.id = f.folder_id AND d.deleted_at IS NOT NULL))')
    folders = all<FolderRow>(`SELECT * FROM folders WHERE user_id = ? AND deleted_at IS NOT NULL AND (parent_id IS NULL OR parent_id NOT IN (SELECT id FROM folders WHERE deleted_at IS NOT NULL)) ORDER BY deleted_at DESC`, [user.id])
  } else {
    where.push('f.deleted_at IS NULL')
  }
  if (view === 'starred') {
    where.push('f.starred = 1')
    folders = all<FolderRow>('SELECT * FROM folders WHERE user_id = ? AND starred = 1 AND deleted_at IS NULL ORDER BY name', [user.id])
  }

  const text = q(req.query.q)?.trim()
  if (text) {
    where.push(`(f.name LIKE @text ESCAPE '\\' OR f.description LIKE @text ESCAPE '\\' OR EXISTS (SELECT 1 FROM file_tags t WHERE t.file_id = f.id AND t.tag LIKE @text ESCAPE '\\'))`)
    p.text = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
    if (view === 'search') {
      folders = all<FolderRow>(`SELECT * FROM folders WHERE user_id = ? AND deleted_at IS NULL AND name LIKE ? ESCAPE '\\' ORDER BY name LIMIT 50`, [user.id, p.text])
    }
  }
  const accountId = q(req.query.accountId)
  if (accountId) { where.push('f.account_id = @acc'); p.acc = accountId }
  const tag = q(req.query.tag)
  if (tag) { where.push('EXISTS (SELECT 1 FROM file_tags t WHERE t.file_id = f.id AND t.tag = @tag)'); p.tag = tag }
  const min = optNum(q(req.query.minSize)); if (min !== null) { where.push('f.size >= @min'); p.min = min }
  const max = optNum(q(req.query.maxSize)); if (max !== null) { where.push('f.size <= @max'); p.max = max }
  const from = q(req.query.from); if (from) { where.push('f.created_at >= @from'); p.from = from }
  const to = q(req.query.to); if (to) { where.push('f.created_at <= @to'); p.to = `${to}T23:59:59.999Z` }

  let order = sortClause(q(req.query.sort), q(req.query.order)).replace(/^(\w)/, 'f.$1')
  if (view === 'recent') order = 'COALESCE(f.opened_at, f.created_at) DESC'
  if (view === 'trash') order = 'f.deleted_at DESC'
  const limit = Math.max(1, Math.min(Math.floor(Number(q(req.query.limit))) || 500, 2000))

  let rows = all<FileRow>(`SELECT f.* FROM files f WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${limit}`, p)
  const kind = q(req.query.kind)
  if (kind && (FILE_KINDS as readonly string[]).includes(kind)) {
    rows = rows.filter((f) => kindOf(f.mime, f.name) === kind)
    folders = []
  }
  if (accountId || tag || min !== null || max !== null || from || to) folders = []
  res.json({ folders: folders.map((f) => folderView(f)), files: rows.map((f) => fileView(f, { path: crumbs(f.folder_id).map((c) => c.name).join(' / ') }, req.user!.id)) })
}))

filesRouter.get('/tags', (req, res) => {
  res.json(all('SELECT t.tag, COUNT(*) count FROM file_tags t JOIN files f ON f.id = t.file_id WHERE f.user_id = ? AND f.deleted_at IS NULL GROUP BY t.tag ORDER BY count DESC', [req.user!.id]))
})

/* ---------------- Single file ---------------- */

filesRouter.get('/files/:id', h((req, res) => {
  const { file, role } = loadFile(req.user!, String(req.params.id))
  const shares = role === 'owner' ? all(`SELECT id, token, expires_at, max_downloads, download_count, view_count, password_hash IS NOT NULL AS has_password FROM shares WHERE target_type='file' AND target_id = ? AND revoked_at IS NULL`, [file.id]) : []
  const invites = role === 'owner' ? all(`SELECT id, email, role, status FROM invites WHERE target_type='file' AND target_id = ?`, [file.id]) : []
  const owner = one<{ name: string; email: string }>('SELECT name, email FROM users WHERE id = ?', [file.user_id])
  res.json(fileView(file, { role, path: crumbs(file.folder_id), shares, invites, owner }, req.user!.id))
}))

filesRouter.get(['/files/:id/content', '/files/:id/download'], h(async (req, res) => {
  const { file } = loadFile(req.user!, String(req.params.id))
  const download = req.path.endsWith('/download') || req.query.download === '1'
  if (!req.headers.range || req.headers.range.startsWith('bytes=0-')) {
    run('UPDATE files SET opened_at = ? WHERE id = ?', [now(), file.id])
  }
  if (download) logActivity(req.user!.id, 'file.download', 'file', file.id, { name: file.name })
  await sendFile(req, res, file, { download })
}))

function setTags(fileId: string, tags: unknown) {
  if (!Array.isArray(tags)) throw badRequest('tags must be a list')
  const clean = [...new Set(tags.map((t) => String(t).trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 20)
  run('DELETE FROM file_tags WHERE file_id = ?', [fileId])
  for (const t of clean) run('INSERT INTO file_tags (file_id, tag) VALUES (?, ?)', [fileId, t])
}

function assertTargetFolder(user: AuthUser, ownerId: string, folderId: string | null) {
  if (!folderId) {
    if (user.id !== ownerId) throw forbidden('Only the owner can move items to the root')
    return
  }
  const { folder } = loadFolder(user, folderId, 'editor')
  if (folder.user_id !== ownerId) throw badRequest('Items can only be moved within the same owner\'s drive')
  if (folder.deleted_at) throw badRequest('Target folder is in the trash')
}

filesRouter.patch('/files/:id', h((req, res) => {
  const user = req.user!
  const { file, role } = loadFile(user, String(req.params.id), 'editor')
  const b = req.body ?? {}
  const t = now()
  if (b.name !== undefined) {
    const name = safeName(str(b.name, 'Name', { max: 255 }))
    run('UPDATE files SET name = ?, updated_at = ? WHERE id = ?', [name, t, file.id])
    logActivity(user.id, 'file.rename', 'file', file.id, { from: file.name, to: name })
  }
  if (b.folderId !== undefined) {
    const target = optId(b.folderId, 'folderId')
    assertTargetFolder(user, file.user_id, target)
    run('UPDATE files SET folder_id = ?, updated_at = ? WHERE id = ?', [target, t, file.id])
    logActivity(user.id, 'file.move', 'file', file.id, { name: file.name })
  }
  if (b.description !== undefined) run('UPDATE files SET description = ? WHERE id = ?', [str(b.description, 'Description', { optional: true, max: 2000 }) || null, file.id])
  if (b.tags !== undefined) setTags(file.id, b.tags)
  if (b.starred !== undefined) {
    if (role !== 'owner') throw forbidden()
    run('UPDATE files SET starred = ? WHERE id = ?', [!!b.starred, file.id])
  }
  res.json(fileView(one<FileRow>('SELECT * FROM files WHERE id = ?', [file.id])!, {}, req.user!.id))
}))

filesRouter.post('/files/:id/transfer', h(async (req, res) => {
  const user = req.user!
  const { file } = loadFile(user, String(req.params.id), 'owner')
  const target = getAccount(user.id, str(req.body?.accountId, 'accountId'))
  if (!target) throw notFound('Account')
  try {
    const updated = await transferFile(file, target)
    logActivity(user.id, 'file.transfer', 'file', file.id, { name: file.name, to: target.label })
    res.json(fileView(updated, {}, req.user!.id))
  } catch (e) {
    if (e instanceof HttpError) throw e
    throw new HttpError(502, 'PROVIDER_ERROR', e instanceof Error ? e.message : String(e))
  }
}))

filesRouter.post('/files/:id/copy', h(async (req, res) => {
  const user = req.user!
  const { file } = loadFile(user, String(req.params.id), 'viewer')
  const stream: Readable = await openContent(file)
  const ownCopy = file.user_id === user.id
  const base = file.name.replace(/(\.[^.]*)?$/, (ext) => ` (copia)${ext}`)
  const copy = await storeFile({ ownerId: user.id, actorId: user.id, stream, name: ownCopy ? base : file.name, mime: file.mime, sizeHint: file.size, folderId: ownCopy ? file.folder_id : null, abortOnError: true })
  res.status(201).json(fileView(copy, {}, req.user!.id))
}))

/* ---------------- Batch operations ---------------- */

function softDeleteFolder(folderId: string, t: string) {
  const tree = descendantFolderIds(folderId)
  const marks = tree.map(() => '?').join(',')
  run(`UPDATE folders SET deleted_at = ? WHERE id IN (${marks}) AND deleted_at IS NULL`, [t, ...tree])
  run(`UPDATE files SET deleted_at = ? WHERE folder_id IN (${marks}) AND deleted_at IS NULL`, [t, ...tree])
}

function restoreFolder(folder: FolderRow) {
  const tree = descendantFolderIds(folder.id)
  const marks = tree.map(() => '?').join(',')
  // Restore everything that was trashed together with this folder.
  run(`UPDATE folders SET deleted_at = NULL WHERE id IN (${marks}) AND deleted_at = ?`, [...tree, folder.deleted_at])
  run(`UPDATE files SET deleted_at = NULL WHERE folder_id IN (${marks}) AND deleted_at = ?`, [...tree, folder.deleted_at])
  run('UPDATE folders SET deleted_at = NULL WHERE id = ?', [folder.id])
  if (folder.parent_id && one('SELECT 1 FROM folders WHERE id = ? AND deleted_at IS NOT NULL', [folder.parent_id])) {
    run('UPDATE folders SET parent_id = NULL WHERE id = ?', [folder.id])
  }
}

async function purgeFolder(folderId: string) {
  const tree = descendantFolderIds(folderId)
  const marks = tree.map(() => '?').join(',')
  const files = all<FileRow>(`SELECT * FROM files WHERE folder_id IN (${marks})`, tree)
  const errors: string[] = []
  for (const f of files) await purgeFile(f).catch((e) => errors.push(`${f.name}: ${e.message}`))
  if (!errors.length) run('DELETE FROM folders WHERE id = ?', [folderId])
  return errors
}

filesRouter.post('/batch', h(async (req, res) => {
  const user = req.user!
  const b = req.body ?? {}
  const fileIds = b.fileIds ? ids(b.fileIds, 'fileIds') : []
  const folderIds = b.folderIds ? ids(b.folderIds, 'folderIds') : []
  const action = String(b.action)
  const t = now()
  const errors: string[] = []

  if (action === 'move') {
    const target = optId(b.folderId, 'folderId')
    for (const id of folderIds) {
      const { folder } = loadFolder(user, id, 'owner')
      assertTargetFolder(user, folder.user_id, target)
      if (target && descendantFolderIds(folder.id).includes(target)) throw badRequest(`Cannot move "${folder.name}" into itself`)
    }
    for (const id of fileIds) assertTargetFolder(user, loadFile(user, id, 'editor').file.user_id, target)
    tx(() => {
      for (const id of folderIds) run('UPDATE folders SET parent_id = ?, updated_at = ? WHERE id = ?', [target, t, id])
      for (const id of fileIds) run('UPDATE files SET folder_id = ?, updated_at = ? WHERE id = ?', [target, t, id])
    })
    logActivity(user.id, 'batch.move', 'folder', target, { files: fileIds.length, folders: folderIds.length })
  } else if (action === 'trash') {
    tx(() => {
      for (const id of fileIds) run('UPDATE files SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL', [t, loadFile(user, id, 'owner').file.id])
      for (const id of folderIds) softDeleteFolder(loadFolder(user, id, 'owner').folder.id, t)
    })
    logActivity(user.id, 'batch.trash', undefined, null, { files: fileIds.length, folders: folderIds.length })
  } else if (action === 'restore') {
    tx(() => {
      for (const id of fileIds) {
        const { file } = loadFile(user, id, 'owner')
        const parentGone = file.folder_id && one('SELECT 1 FROM folders WHERE id = ? AND deleted_at IS NOT NULL', [file.folder_id])
        run('UPDATE files SET deleted_at = NULL, folder_id = ? WHERE id = ?', [parentGone ? null : file.folder_id, file.id])
      }
      for (const id of folderIds) restoreFolder(loadFolder(user, id, 'owner').folder)
    })
    logActivity(user.id, 'batch.restore', undefined, null, { files: fileIds.length, folders: folderIds.length })
  } else if (action === 'delete') {
    for (const id of fileIds) {
      const { file } = loadFile(user, id, 'owner')
      await purgeFile(file).catch((e) => errors.push(`${file.name}: ${e.message}`))
    }
    for (const id of folderIds) errors.push(...(await purgeFolder(loadFolder(user, id, 'owner').folder.id)))
    logActivity(user.id, 'batch.delete', undefined, null, { files: fileIds.length, folders: folderIds.length, errors: errors.length })
  } else if (action === 'star' || action === 'unstar') {
    const v = action === 'star'
    for (const id of fileIds) run('UPDATE files SET starred = ? WHERE id = ?', [v, loadFile(user, id, 'owner').file.id])
    for (const id of folderIds) run('UPDATE folders SET starred = ? WHERE id = ?', [v, loadFolder(user, id, 'owner').folder.id])
  } else {
    throw badRequest('Unknown action')
  }
  res.json({ ok: errors.length === 0, errors })
}))

filesRouter.post('/trash/empty', h(async (req, res) => {
  const user = req.user!
  const errors: string[] = []
  const folders = all<FolderRow>(`SELECT * FROM folders WHERE user_id = ? AND deleted_at IS NOT NULL AND (parent_id IS NULL OR parent_id NOT IN (SELECT id FROM folders WHERE deleted_at IS NOT NULL))`, [user.id])
  for (const f of folders) errors.push(...(await purgeFolder(f.id)))
  for (const f of all<FileRow>('SELECT * FROM files WHERE user_id = ? AND deleted_at IS NOT NULL', [user.id])) {
    await purgeFile(f).catch((e) => errors.push(`${f.name}: ${e.message}`))
  }
  logActivity(user.id, 'trash.empty', undefined, null, { errors: errors.length })
  res.json({ ok: !errors.length, errors })
}))

/* ---------------- ZIP downloads ---------------- */

const zipTickets = new Map<string, { userId: string; fileIds: string[]; folderIds: string[]; exp: number }>()

filesRouter.post('/zip', h((req, res) => {
  const fileIds = req.body?.fileIds ? ids(req.body.fileIds) : []
  const folderIds = req.body?.folderIds ? ids(req.body.folderIds) : []
  if (!fileIds.length && !folderIds.length) throw badRequest('Nothing selected')
  for (const id of fileIds) loadFile(req.user!, id)
  for (const id of folderIds) loadFolder(req.user!, id)
  const ticket = newId()
  for (const [k, v] of zipTickets) if (v.exp < Date.now()) zipTickets.delete(k)
  // Bounded memory: a user can hold at most 20 pending tickets.
  if ([...zipTickets.values()].filter((v) => v.userId === req.user!.id).length >= 20) throw new HttpError(429, 'TOO_MANY_REQUESTS', 'Too many pending downloads')
  zipTickets.set(ticket, { userId: req.user!.id, fileIds, folderIds, exp: Date.now() + 5 * 60_000 })
  res.json({ url: `/api/zip/${ticket}` })
}))

filesRouter.get('/zip/:ticket', h(async (req, res) => {
  const t = zipTickets.get(String(req.params.ticket))
  if (!t || t.exp < Date.now() || t.userId !== req.user!.id) throw notFound('Download')
  zipTickets.delete(String(req.params.ticket))
  const entries: { file: FileRow; path: string }[] = []
  for (const id of t.fileIds) entries.push({ file: loadFile(req.user!, id).file, path: '' })
  const walk = (folderId: string, prefix: string) => {
    for (const f of all<FileRow>('SELECT * FROM files WHERE folder_id = ? AND deleted_at IS NULL', [folderId])) entries.push({ file: f, path: prefix })
    for (const sub of all<FolderRow>('SELECT * FROM folders WHERE parent_id = ? AND deleted_at IS NULL', [folderId])) walk(sub.id, `${prefix}${sub.name}/`)
  }
  for (const id of t.folderIds) {
    const { folder } = loadFolder(req.user!, id)
    walk(folder.id, `${folder.name}/`)
  }
  await streamZip(res, entries, t.folderIds.length === 1 && !t.fileIds.length ? (entries[0]?.path.split('/')[0] || 'carpeta') : 'confluo')
  logActivity(req.user!.id, 'zip.download', undefined, null, { files: entries.length })
}))

export async function streamZip(res: import('express').Response, entries: { file: FileRow; path: string }[], baseName: string) {
  res.setHeader('Content-Type', 'application/zip')
  res.setHeader('Content-Disposition', contentDisposition('attachment', `${baseName}.zip`))
  const zip = new ZipArchive({ zlib: { level: 1 } })
  zip.on('error', () => res.destroy())
  zip.on('warning', () => undefined)
  zip.pipe(res)
  const used = new Set<string>()
  for (const { file, path } of entries) {
    const account = one<AccountRow>('SELECT * FROM accounts WHERE id = ?', [file.account_id])
    if (!account) continue
    let name = `${path}${file.name}`
    for (let i = 1; used.has(name); i++) name = `${path}${file.name.replace(/(\.[^.]*)?$/, (ext) => ` (${i})${ext}`)}`
    used.add(name)
    const stream = await openContent(file, account).catch(() => null)
    if (!stream) continue
    zip.append(stream, { name, date: new Date(file.created_at) })
    // Wait for this entry before opening the next provider stream; stop if the stream or client fails.
    const ok = await new Promise<boolean>((resolve) => {
      zip.once('entry', () => resolve(true))
      stream.once('error', () => resolve(false))
      res.once('close', () => resolve(false))
    })
    if (!ok || res.destroyed) { stream.destroy(); zip.abort(); return res.destroy() }
  }
  await zip.finalize()
}

/* ---------------- Folders ---------------- */

foldersRouter.get('/tree', (req, res) => {
  res.json(all<FolderRow>('SELECT * FROM folders WHERE user_id = ? AND deleted_at IS NULL ORDER BY name COLLATE NOCASE', [req.user!.id])
    .map((f) => ({ id: f.id, name: f.name, parentId: f.parent_id, color: f.color, icon: f.icon })))
})

foldersRouter.post('/', h((req, res) => {
  const user = req.user!
  const parentId = optId(req.body?.parentId, 'parentId')
  let ownerId = user.id
  if (parentId) {
    const { folder } = loadFolder(user, parentId, 'editor')
    ownerId = folder.user_id
  }
  const name = safeName(str(req.body?.name, 'Name', { max: 255 }))
  const id = newId()
  const t = now()
  run('INSERT INTO folders (id, user_id, parent_id, name, color, icon, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)', [
    id, ownerId, parentId, name, colorOf(req.body?.color), iconOf(req.body?.icon), t, t,
  ])
  logActivity(user.id, 'folder.create', 'folder', id, { name })
  res.status(201).json(folderView(one<FolderRow>('SELECT * FROM folders WHERE id = ?', [id])!))
}))

const colorOf = (v: unknown) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : '#4f7cff')
const iconOf = (v: unknown) => (typeof v === 'string' && v.length <= 16 ? v || null : null)

foldersRouter.patch('/:id', h((req, res) => {
  const user = req.user!
  const { folder, role } = loadFolder(user, String(req.params.id), 'editor')
  const b = req.body ?? {}
  const t = now()
  if (b.name !== undefined) {
    const name = safeName(str(b.name, 'Name', { max: 255 }))
    run('UPDATE folders SET name = ?, updated_at = ? WHERE id = ?', [name, t, folder.id])
    logActivity(user.id, 'folder.rename', 'folder', folder.id, { from: folder.name, to: name })
  }
  if (b.color !== undefined) run('UPDATE folders SET color = ? WHERE id = ?', [colorOf(b.color), folder.id])
  if (b.icon !== undefined) run('UPDATE folders SET icon = ? WHERE id = ?', [iconOf(b.icon), folder.id])
  if (b.starred !== undefined) {
    if (role !== 'owner') throw forbidden()
    run('UPDATE folders SET starred = ? WHERE id = ?', [!!b.starred, folder.id])
  }
  if (b.parentId !== undefined) {
    if (role !== 'owner') throw forbidden()
    const target = optId(b.parentId, 'parentId')
    assertTargetFolder(user, folder.user_id, target)
    if (target && descendantFolderIds(folder.id).includes(target)) throw badRequest('Cannot move a folder into itself')
    run('UPDATE folders SET parent_id = ?, updated_at = ? WHERE id = ?', [target, t, folder.id])
  }
  res.json(folderView(one<FolderRow>('SELECT * FROM folders WHERE id = ?', [folder.id])!))
}))

/** Upload target info for folder uploads (keeps the directory structure). */
foldersRouter.post('/ensure-path', h((req, res) => {
  const user = req.user!
  let parentId: string | null = optId(req.body?.parentId, 'parentId')
  let ownerId = user.id
  if (parentId) ownerId = loadFolder(user, parentId, 'editor').folder.user_id
  const parts = String(req.body?.path ?? '').split('/').map((s) => s.trim()).filter(Boolean).slice(0, 32)
  const t = now()
  for (const part of parts) {
    const name = safeName(part)
    const existing = one<FolderRow>(`SELECT * FROM folders WHERE user_id = ? AND parent_id IS ? AND name = ? AND deleted_at IS NULL`, [ownerId, parentId, name])
    if (existing) { parentId = existing.id; continue }
    const id = newId()
    run('INSERT INTO folders (id, user_id, parent_id, name, created_at, updated_at) VALUES (?,?,?,?,?,?)', [id, ownerId, parentId, name, t, t])
    parentId = id
  }
  res.json({ folderId: parentId })
}))

export { guessMime }
