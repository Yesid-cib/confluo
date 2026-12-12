import { Router } from 'express'
import { all, logActivity, now, one, run } from '../db.js'
import { hashPassword, newId, randomToken, sha256, sign, verifyPassword, verifySigned } from '../lib/crypto.js'
import { RateLimiter, clientKey } from '../lib/limit.js'
import { parseCookies } from '../lib/auth.js'
import { config } from '../config.js'
import type { Request } from 'express'
import { HttpError, badRequest, forbidden, h, notFound, optNum, q, str } from '../lib/http.js'
import { descendantFolderIds, loadFile, loadFolder, type FileRow, type FolderRow } from '../services/access.js'
import { fileView, folderView, inlineSafe, sendFile } from '../services/files.js'
import { streamZip } from './files.js'

/* ---------------- Share links (owner side) ---------------- */

export const sharesRouter = Router()

function targetName(type: string, id: string) {
  const row = type === 'file' ? one<{ name: string }>('SELECT name FROM files WHERE id = ?', [id]) : one<{ name: string }>('SELECT name FROM folders WHERE id = ?', [id])
  return row?.name ?? '(eliminado)'
}

const shareView = (s: any) => ({
  id: s.id, token: s.token, url: `/s/${s.token}`, targetType: s.target_type, targetId: s.target_id, targetName: targetName(s.target_type, s.target_id),
  hasPassword: !!s.password_hash, expiresAt: s.expires_at, maxDownloads: s.max_downloads, downloadCount: s.download_count,
  viewCount: s.view_count, allowDownload: !!s.allow_download, createdAt: s.created_at,
  expired: !!(s.expires_at && Date.parse(s.expires_at) < Date.now()) || (s.max_downloads !== null && s.download_count >= s.max_downloads),
})

sharesRouter.get('/', (req, res) => {
  res.json(all('SELECT * FROM shares WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC', [req.user!.id]).map(shareView))
})

async function applyOptions(b: any) {
  const expiresAt = b.expiresAt ? new Date(b.expiresAt) : null
  if (expiresAt && Number.isNaN(expiresAt.getTime())) throw badRequest('Invalid expiry date')
  const maxDownloads = optNum(b.maxDownloads)
  return {
    password_hash: b.password ? await hashPassword(str(b.password, 'Password', { min: 8, max: 200 })) : null,
    expires_at: expiresAt?.toISOString() ?? null,
    max_downloads: maxDownloads && maxDownloads > 0 ? Math.floor(maxDownloads) : null,
    allow_download: b.allowDownload !== false,
  }
}

sharesRouter.post('/', h(async (req, res) => {
  const user = req.user!
  const type = req.body?.targetType === 'folder' ? 'folder' : 'file'
  const targetId = str(req.body?.targetId, 'targetId')
  if (type === 'file') loadFile(user, targetId, 'owner')
  else loadFolder(user, targetId, 'owner')
  const o = await applyOptions(req.body ?? {})
  const id = newId()
  run(`INSERT INTO shares (id, user_id, target_type, target_id, token, password_hash, expires_at, max_downloads, allow_download, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`, [id, user.id, type, targetId, randomToken(18), o.password_hash, o.expires_at, o.max_downloads, o.allow_download, now()])
  logActivity(user.id, 'share.create', type, targetId, { name: targetName(type, targetId) })
  res.status(201).json(shareView(one('SELECT * FROM shares WHERE id = ?', [id])))
}))

sharesRouter.patch('/:id', h(async (req, res) => {
  const s = one<any>('SELECT * FROM shares WHERE id = ? AND user_id = ? AND revoked_at IS NULL', [req.params.id, req.user!.id])
  if (!s) throw notFound('Share')
  const b = req.body ?? {}
  const o = await applyOptions({ ...b, allowDownload: b.allowDownload ?? !!s.allow_download })
  run('UPDATE shares SET password_hash = ?, expires_at = ?, max_downloads = ?, allow_download = ? WHERE id = ?', [
    b.password === undefined ? s.password_hash : o.password_hash, o.expires_at, o.max_downloads, o.allow_download, s.id,
  ])
  res.json(shareView(one('SELECT * FROM shares WHERE id = ?', [s.id])))
}))

sharesRouter.delete('/:id', h((req, res) => {
  const r = run('UPDATE shares SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL', [now(), req.params.id, req.user!.id])
  if (!r.changes) throw notFound('Share')
  logActivity(req.user!.id, 'share.revoke', 'share', String(req.params.id))
  res.json({ ok: true })
}))

/* ---------------- Public access (no login) ---------------- */

export const publicRouter = Router()

/**
 * The unlock key of a password-protected link lives in an httpOnly cookie scoped to that link's API
 * path: it never appears in URLs (history, logs, Referer) and page scripts cannot read it.
 */
const SHARE_COOKIE = 'confluo_share'
const shareKey = (req: Request) => parseCookies(req)[SHARE_COOKIE]

function loadShare(token: string, key?: string) {
  const s = one<any>('SELECT * FROM shares WHERE token = ? AND revoked_at IS NULL', [token])
  if (!s) throw notFound('Link')
  if (s.expires_at && Date.parse(s.expires_at) < Date.now()) throw new HttpError(410, 'EXPIRED', 'This link has expired')
  const target = s.target_type === 'file'
    ? one<FileRow>('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL', [s.target_id])
    : one<FolderRow>('SELECT * FROM folders WHERE id = ? AND deleted_at IS NULL', [s.target_id])
  if (!target) throw notFound('Link')
  const k = verifySigned<{ sid: string; pv?: string }>(key)
  const unlocked = !s.password_hash || (!!k && k.sid === s.id && k.pv === passwordVersion(s))
  return { s, target, unlocked }
}

/** Unlock keys embed a fingerprint of the current password, so changing it revokes every earlier unlock. */
const passwordVersion = (s: { password_hash: string | null }) => sha256(s.password_hash ?? '').slice(0, 16)

const limitReached = (s: any) => s.max_downloads !== null && s.download_count >= s.max_downloads

/**
 * Formats a browser can show without handing over a reusable copy in a different way than "download".
 * Exactly the types sendFile serves inline: anything else would arrive as an attachment, a download.
 */
const previewable = (mime: string) => inlineSafe(mime) && mime !== 'application/json'

const publicFile = (f: FileRow) => {
  const v = fileView(f)
  return { id: v.id, name: v.name, mime: v.mime, kind: v.kind, size: v.size, createdAt: v.createdAt, folderId: v.folderId }
}

publicRouter.get('/:token', h((req, res) => {
  const { s, target, unlocked } = loadShare(String(req.params.token), shareKey(req))
  const owner = one<{ name: string }>('SELECT name FROM users WHERE id = ?', [s.user_id])
  const base = {
    type: s.target_type, name: target.name, owner: owner?.name, needsPassword: !unlocked, allowDownload: !!s.allow_download, expiresAt: s.expires_at,
    downloadsLeft: s.max_downloads === null ? null : Math.max(0, s.max_downloads - s.download_count),
  }
  if (!unlocked) return res.json(base)
  if (!q(req.query.folderId)) run('UPDATE shares SET view_count = view_count + 1 WHERE id = ?', [s.id])
  if (s.target_type === 'file') return res.json({ ...base, file: publicFile(target as FileRow) })
  // Folder share: browse within the shared tree only.
  const folderId = q(req.query.folderId) || target.id
  const allowed = descendantFolderIds(target.id, true)
  if (!allowed.includes(folderId)) throw notFound('Folder')
  const path: { id: string; name: string }[] = []
  for (let cur: FolderRow | undefined = one<FolderRow>('SELECT * FROM folders WHERE id = ?', [folderId]); cur; cur = cur.id === target.id ? undefined : one<FolderRow>('SELECT * FROM folders WHERE id = ?', [cur.parent_id])) {
    path.unshift({ id: cur.id, name: cur.name })
  }
  res.json({
    ...base,
    breadcrumbs: path,
    folders: all<FolderRow>('SELECT * FROM folders WHERE parent_id = ? AND deleted_at IS NULL ORDER BY name', [folderId]).map((f) => ({ id: f.id, name: f.name, color: f.color, icon: f.icon, itemCount: folderView(f).itemCount })),
    files: all<FileRow>('SELECT * FROM files WHERE folder_id = ? AND deleted_at IS NULL ORDER BY name', [folderId]).map(publicFile),
  })
}))

const unlockLimit = new RateLimiter(8, 10 * 60_000)
// Per link, whatever the number of addresses guessing: a botnet cannot try the password faster.
const unlockPerLink = new RateLimiter(30, 10 * 60_000)
publicRouter.post('/:token/unlock', h(async (req, res) => {
  const { s } = loadShare(String(req.params.token))
  if (!s.password_hash) return res.json({ ok: true })
  const k = `${clientKey(req.ip)}|${s.id}`
  if (unlockLimit.blocked(k) || unlockPerLink.blocked(s.id)) throw new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts, wait a few minutes')
  if (!(await verifyPassword(String(req.body?.password ?? '').slice(0, 200), s.password_hash))) {
    unlockLimit.hit(k)
    unlockPerLink.hit(s.id)
    throw new HttpError(401, 'WRONG_PASSWORD', 'Wrong password')
  }
  unlockLimit.reset(k)
  res.cookie(SHARE_COOKIE, sign({ sid: s.id, pv: passwordVersion(s) }, 12 * 3600), {
    httpOnly: true, sameSite: 'lax', secure: config.secureCookies, maxAge: 12 * 3600_000, path: `/api/public/${s.token}`,
  })
  res.json({ ok: true })
}))

function shareFile(s: any, target: FileRow | FolderRow, fileId?: string) {
  if (s.target_type === 'file') return target as FileRow
  const f = one<FileRow>('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL', [fileId ?? ''])
  if (!f || !f.folder_id || !descendantFolderIds(target.id, true).includes(f.folder_id)) throw notFound('File')
  return f
}

publicRouter.get(['/:token/content', '/:token/files/:fileId/content'], h(async (req, res) => {
  const { s, target, unlocked } = loadShare(String(req.params.token), shareKey(req))
  if (!unlocked) throw new HttpError(401, 'PASSWORD_REQUIRED', 'Password required')
  const file = shareFile(s, target, req.params.fileId as string | undefined)
  const download = req.query.download === '1'
  // Once the limit is used up the content is gone for everyone, inline views included.
  if (limitReached(s)) throw new HttpError(410, 'LIMIT_REACHED', 'This link reached its download limit')
  // "Inline" of a file the browser cannot display is just a download under another name, so links that
  // forbid or count downloads only stream previewable formats inline.
  if (!download && (!s.allow_download || s.max_downloads !== null) && !previewable(file.mime)) {
    throw forbidden('This file can only be downloaded, and this link does not allow it')
  }
  if (download) {
    if (!s.allow_download) throw forbidden('The owner disabled downloads for this link')
    run('UPDATE shares SET download_count = download_count + 1 WHERE id = ?', [s.id])
    logActivity(s.user_id, 'share.download', 'file', file.id, { name: file.name })
  }
  await sendFile(req, res, file, { download })
}))

publicRouter.get('/:token/zip', h(async (req, res) => {
  const { s, target, unlocked } = loadShare(String(req.params.token), shareKey(req))
  if (!unlocked) throw new HttpError(401, 'PASSWORD_REQUIRED', 'Password required')
  if (s.target_type !== 'folder' || !s.allow_download) throw forbidden()
  if (limitReached(s)) throw new HttpError(410, 'LIMIT_REACHED', 'This link reached its download limit')
  run('UPDATE shares SET download_count = download_count + 1 WHERE id = ?', [s.id])
  const entries: { file: FileRow; path: string }[] = []
  const walk = (folderId: string, prefix: string) => {
    for (const f of all<FileRow>('SELECT * FROM files WHERE folder_id = ? AND deleted_at IS NULL', [folderId])) entries.push({ file: f, path: prefix })
    for (const sub of all<FolderRow>('SELECT * FROM folders WHERE parent_id = ? AND deleted_at IS NULL', [folderId])) walk(sub.id, `${prefix}${sub.name}/`)
  }
  walk(target.id, '')
  await streamZip(res, entries, target.name)
}))

/* ---------------- Invites (share with registered people) ---------------- */

export const invitesRouter = Router()

invitesRouter.get('/', (req, res) => {
  const user = req.user!
  const sent = all<any>('SELECT * FROM invites WHERE owner_id = ? ORDER BY created_at DESC', [user.id])
  const received = all<any>(`SELECT i.*, u.name owner_name, u.email owner_email FROM invites i JOIN users u ON u.id = i.owner_id WHERE i.email = ? AND i.status != 'declined' ORDER BY i.created_at DESC`, [user.email])
  const view = (i: any) => ({
    id: i.id, email: i.email, targetType: i.target_type, targetId: i.target_id, targetName: targetName(i.target_type, i.target_id),
    role: i.role, status: i.status, createdAt: i.created_at, owner: i.owner_name ? { name: i.owner_name, email: i.owner_email } : undefined,
  })
  res.json({ sent: sent.map(view), received: received.map(view) })
})

invitesRouter.get('/items', (req, res) => {
  // Everything that others shared with me and that I accepted.
  const user = req.user!
  const rows = all<any>(`SELECT i.*, u.name owner_name FROM invites i JOIN users u ON u.id = i.owner_id WHERE i.email = ? AND i.status = 'accepted' ORDER BY i.responded_at DESC`, [user.email])
  const folders: any[] = []
  const files: any[] = []
  for (const i of rows) {
    if (i.target_type === 'folder') {
      const f = one<FolderRow>('SELECT * FROM folders WHERE id = ? AND deleted_at IS NULL', [i.target_id])
      if (f) folders.push(folderView(f, { sharedRole: i.role, ownerName: i.owner_name }))
    } else {
      const f = one<FileRow>('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL', [i.target_id])
      if (f) files.push(fileView(f, { sharedRole: i.role, ownerName: i.owner_name }, user.id))
    }
  }
  res.json({ folders, files })
})

const inviteLimit = new RateLimiter(30, 10 * 60_000)

invitesRouter.post('/', h((req, res) => {
  const user = req.user!
  if (inviteLimit.blocked(user.id)) throw new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts, wait a few minutes')
  inviteLimit.hit(user.id)
  const email = str(req.body?.email, 'Email', { max: 190 }).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest('Invalid email address')
  if (email === user.email.toLowerCase()) throw badRequest('You already own this item')
  const type = req.body?.targetType === 'folder' ? 'folder' : 'file'
  const targetId = str(req.body?.targetId, 'targetId')
  if (type === 'file') loadFile(user, targetId, 'owner')
  else loadFolder(user, targetId, 'owner')
  const role = req.body?.role === 'editor' ? 'editor' : 'viewer'
  // Invites only go to existing accounts. Otherwise whoever registered that address later (this
  // server does not verify emails) would receive the item.
  if (!one(`SELECT 1 FROM users WHERE email = ? AND status = 'active'`, [email])) throw new HttpError(404, 'USER_NOT_FOUND', 'No account uses that email on this server. Ask them to register first.')
  run(`INSERT INTO invites (id, owner_id, email, target_type, target_id, role, created_at) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(owner_id, email, target_type, target_id) DO UPDATE SET role = excluded.role, status = CASE WHEN status = 'declined' THEN 'pending' ELSE status END`,
  [newId(), user.id, email, type, targetId, role, now()])
  logActivity(user.id, 'invite.create', type, targetId, { email, role })
  res.status(201).json({ ok: true, registered: true })
}))

invitesRouter.post('/:id/:answer', h((req, res) => {
  const answer = req.params.answer === 'accept' ? 'accepted' : req.params.answer === 'decline' ? 'declined' : null
  if (!answer) throw notFound()
  const r = run('UPDATE invites SET status = ?, responded_at = ? WHERE id = ? AND email = ?', [answer, now(), req.params.id, req.user!.email])
  if (!r.changes) throw notFound('Invite')
  logActivity(req.user!.id, `invite.${answer === 'accepted' ? 'accept' : 'decline'}`, 'invite', String(req.params.id))
  res.json({ ok: true })
}))

invitesRouter.delete('/:id', h((req, res) => {
  const r = run('DELETE FROM invites WHERE id = ? AND (owner_id = ? OR email = ?)', [req.params.id, req.user!.id, req.user!.email])
  if (!r.changes) throw notFound('Invite')
  res.json({ ok: true })
}))
