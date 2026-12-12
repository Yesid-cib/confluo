import fs from 'node:fs'
import { VERSION } from '../version.js'
import os from 'node:os'
import path from 'node:path'
import { Router } from 'express'
import { config } from '../config.js'
import { all, db, logActivity, now, one, run } from '../db.js'
import { API_KEY_PREFIX, requireAdmin, requireRecentAuth } from '../lib/auth.js'
import { newId, randomToken, sha256 } from '../lib/crypto.js'
import { badRequest, contentDisposition, h, notFound, q, str } from '../lib/http.js'
import { defaultRedirectUri, getGoogleConfig, googleConfigSource, setGoogleConfig } from '../services/google-config.js'
import { wipeLocalVolume } from '../services/accounts.js'

/* ---------------- API keys ---------------- */

export const keysRouter = Router()
export const API_SCOPES = ['files:read', 'files:write', 'storage:read'] as const

keysRouter.get('/', (req, res) => {
  res.json(all<any>('SELECT * FROM api_keys WHERE user_id = ? ORDER BY created_at DESC', [req.user!.id]).map((k) => ({
    id: k.id, name: k.name, prefix: k.prefix, scopes: JSON.parse(k.scopes), lastUsedAt: k.last_used_at, expiresAt: k.expires_at,
    revokedAt: k.revoked_at, createdAt: k.created_at,
  })))
})

keysRouter.post('/', requireRecentAuth, h((req, res) => {
  const name = str(req.body?.name, 'Name', { max: 100 })
  const scopes = Array.isArray(req.body?.scopes) ? req.body.scopes.filter((s: string) => (API_SCOPES as readonly string[]).includes(s)) : []
  if (!scopes.length) throw badRequest('Pick at least one scope')
  const days = Number(req.body?.expiresInDays) || 0
  const key = `${API_KEY_PREFIX}${randomToken(30)}`
  const id = newId()
  run('INSERT INTO api_keys (id, user_id, name, prefix, key_hash, scopes, expires_at, created_at) VALUES (?,?,?,?,?,?,?,?)', [
    id, req.user!.id, name, key.slice(0, 12), sha256(key), JSON.stringify(scopes), days > 0 ? new Date(Date.now() + days * 86400_000).toISOString() : null, now(),
  ])
  logActivity(req.user!.id, 'apikey.create', 'api_key', id, { name })
  res.status(201).json({ id, key })
}))

keysRouter.delete('/:id', h((req, res) => {
  const r = run('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL', [now(), req.params.id, req.user!.id])
  if (!r.changes) throw notFound('API key')
  logActivity(req.user!.id, 'apikey.revoke', 'api_key', String(req.params.id))
  res.json({ ok: true })
}))

/* ---------------- Activity ---------------- */

export const activityRouter = Router()

activityRouter.get('/', (req, res) => {
  const before = Number(q(req.query.before)) || Number.MAX_SAFE_INTEGER
  const limit = Math.max(1, Math.min(Math.floor(Number(q(req.query.limit))) || 50, 200))
  const action = q(req.query.action)
  const rows = all<any>(
    `SELECT * FROM activity WHERE user_id = ? AND id < ? ${action ? 'AND action LIKE ?' : ''} ORDER BY id DESC LIMIT ?`,
    action ? [req.user!.id, before, `${action}%`, limit] : [req.user!.id, before, limit],
  )
  res.json(rows.map((r) => ({ id: r.id, action: r.action, entityType: r.entity_type, entityId: r.entity_id, meta: r.meta ? JSON.parse(r.meta) : null, createdAt: r.created_at })))
})

/* ---------------- Administration ---------------- */

export const adminRouter = Router()
adminRouter.use(requireAdmin)

adminRouter.get('/google', (_req, res) => {
  const cfg = getGoogleConfig()
  res.json({
    configured: !!cfg, source: googleConfigSource(), clientId: cfg?.clientId ?? '', redirectUri: cfg?.redirectUri ?? defaultRedirectUri(),
    defaultRedirectUri: defaultRedirectUri(),
  })
})

adminRouter.put('/google', requireRecentAuth, h((req, res) => {
  if (req.body?.clear) {
    setGoogleConfig(null)
  } else {
    const prev = getGoogleConfig()
    const clientSecret = str(req.body?.clientSecret, 'Client secret', { optional: true }) || prev?.clientSecret
    if (!clientSecret) throw badRequest('Client secret is required')
    setGoogleConfig({ clientId: str(req.body?.clientId, 'Client ID'), clientSecret, redirectUri: str(req.body?.redirectUri, 'Redirect URI', { optional: true }) })
  }
  logActivity(req.user!.id, 'admin.google_config', 'settings', null)
  res.json({ ok: true })
}))

adminRouter.get('/users', (_req, res) => {
  res.json(all(`SELECT u.id, u.name, u.email, u.role, u.status, u.totp_secret IS NOT NULL AS twoFactor, u.created_at createdAt,
    (SELECT COUNT(*) FROM files f WHERE f.user_id = u.id) files,
    (SELECT COALESCE(SUM(size),0) FROM files f WHERE f.user_id = u.id) bytes,
    (SELECT COUNT(*) FROM accounts a WHERE a.user_id = u.id) accounts
    FROM users u ORDER BY u.status = 'pending' DESC, u.created_at`).map((u: any) => ({ ...u, twoFactor: !!u.twoFactor })))
})

adminRouter.patch('/users/:id', requireRecentAuth, h((req, res) => {
  const id = String(req.params.id)
  if (!one('SELECT 1 FROM users WHERE id = ?', [id])) throw notFound('User')
  if (req.body?.role !== undefined) {
    const role = req.body.role === 'admin' ? 'admin' : 'user'
    if (id === req.user!.id && role !== 'admin') throw badRequest('You cannot remove your own admin role')
    run('UPDATE users SET role = ? WHERE id = ?', [role, id])
    logActivity(req.user!.id, 'admin.set_role', 'user', id, { role })
  }
  if (req.body?.status !== undefined) {
    const status = req.body.status === 'active' ? 'active' : 'disabled'
    if (id === req.user!.id) throw badRequest('You cannot change your own status')
    run('UPDATE users SET status = ? WHERE id = ?', [status, id])
    // A disabled account is signed out everywhere at once.
    if (status !== 'active') run('DELETE FROM sessions WHERE user_id = ?', [id])
    logActivity(req.user!.id, status === 'active' ? 'admin.approve_user' : 'admin.disable_user', 'user', id)
  }
  res.json({ ok: true })
}))

adminRouter.delete('/users/:id', requireRecentAuth, h(async (req, res) => {
  if (req.params.id === req.user!.id) throw badRequest('You cannot delete yourself')
  const user = one<{ id: string; email: string }>('SELECT id, email FROM users WHERE id = ?', [String(req.params.id)])
  if (!user) throw notFound('User')
  // Their files on the server's own disk go with them (remote providers keep data in the user's own cloud).
  for (const acc of all<any>(`SELECT * FROM accounts WHERE user_id = ? AND provider = 'local'`, [user.id])) await wipeLocalVolume(acc)
  // Invites are addressed by email: without this, whoever registers that address next inherits them.
  run('DELETE FROM invites WHERE email = ?', [user.email])
  run('DELETE FROM users WHERE id = ?', [user.id])
  logActivity(req.user!.id, 'admin.delete_user', 'user', String(req.params.id))
  res.json({ ok: true })
}))

adminRouter.get('/system', (_req, res) => {
  res.json({
    version: VERSION, node: process.version, platform: `${os.type()} ${os.release()}`, uptimeSeconds: Math.round(process.uptime()),
    dbBytes: fs.existsSync(config.dbFile) ? fs.statSync(config.dbFile).size : 0, dataDir: config.dataDir, maxUploadBytes: config.maxUploadBytes,
    registration: config.registration, encryptFiles: config.encryptFiles, localRoots: config.localRoots,
    counts: one('SELECT (SELECT COUNT(*) FROM users) users, (SELECT COUNT(*) FROM files) files, (SELECT COUNT(*) FROM accounts) accounts'),
  })
})

/**
 * Consistent snapshot of the database (credentials stay encrypted). Two steps: a recently confirmed
 * request gets a one-time ticket, and the browser then downloads with it (a plain link cannot ask
 * for the re-confirmation).
 */
const backupTickets = new Map<string, { userId: string; exp: number }>()

adminRouter.post('/backup', requireRecentAuth, (req, res) => {
  for (const [k, v] of backupTickets) if (v.exp < Date.now()) backupTickets.delete(k)
  const ticket = randomToken(24)
  backupTickets.set(ticket, { userId: req.user!.id, exp: Date.now() + 2 * 60_000 })
  res.json({ url: `/api/admin/backup/${ticket}` })
})

adminRouter.get('/backup/:ticket', h(async (req, res) => {
  const t = backupTickets.get(String(req.params.ticket))
  backupTickets.delete(String(req.params.ticket))
  if (!t || t.exp < Date.now() || t.userId !== req.user!.id) throw notFound('Backup')
  const file = path.join(config.dataDir, `.backup-${newId()}.db`)
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`)
  logActivity(req.user!.id, 'admin.backup', 'settings', null)
  res.setHeader('Content-Type', 'application/vnd.sqlite3')
  res.setHeader('Content-Disposition', contentDisposition('attachment', `confluo-${new Date().toISOString().slice(0, 10)}.db`))
  fs.chmodSync(file, 0o600)
  const cleanup = () => fs.rm(file, { force: true }, () => undefined)
  const stream = fs.createReadStream(file)
  stream.on('close', cleanup)
  res.on('close', () => { stream.destroy(); cleanup() })
  stream.pipe(res)
}))
