import path from 'node:path'
import { Router } from 'express'
import { config } from '../config.js'
import { all, logActivity, now, one, run } from '../db.js'
import { driverFor, driverFromSecret, type AccountRow } from '../drivers/index.js'
import { displayNameFromKey, type ProviderId } from '../drivers/types.js'
import { encryptJson, newId } from '../lib/crypto.js'
import { assertPublicEndpoint } from '../lib/netguard.js'
import { HttpError, badRequest, h, notFound, optNum, safeName, str } from '../lib/http.js'
import { getAccount, getAccounts, indexedUsage, syncQuota, toView, wipeLocalVolume } from '../services/accounts.js'
import { getPolicy, savePolicy, storageSummary, ROUTING_MODES, FILE_KINDS, type RoutingMode, type RoutingRule } from '../services/routing.js'
import { OPAQUE_NAME, transferFile } from '../services/files.js'
import type { FileRow } from '../services/access.js'
import { kindOf } from '../services/routing.js'
import { cleanMime } from './uploads.js'

export const accountsRouter = Router()

async function createAccount(userId: string, provider: ProviderId, label: string, secret: Record<string, unknown>, id = newId()) {
  try {
    await driverFromSecret(provider, secret).test()
  } catch (e) {
    throw new HttpError(400, 'CONNECTION_FAILED', `Could not connect: ${e instanceof Error ? e.message : e}`)
  }
  run('INSERT INTO accounts (id, user_id, provider, label, secret, created_at) VALUES (?,?,?,?,?,?)', [id, userId, provider, label, encryptJson(secret), now()])
  const acc = one<AccountRow>('SELECT * FROM accounts WHERE id = ?', [id])!
  await syncQuota(acc)
  logActivity(userId, 'account.connect', 'account', id, { provider, label })
  return toView(one<AccountRow>('SELECT * FROM accounts WHERE id = ?', [id])!)
}

accountsRouter.get('/', (req, res) => {
  res.json(getAccounts(req.user!.id).map(toView))
})

accountsRouter.post('/s3', h(async (req, res) => {
  const b = req.body ?? {}
  const quotaGb = optNum(b.quotaGb)
  const secret = {
    endpoint: str(b.endpoint, 'Endpoint', { optional: true }) || null,
    region: str(b.region, 'Region', { optional: true }) || 'auto',
    bucket: str(b.bucket, 'Bucket', { max: 200 }),
    accessKeyId: str(b.accessKeyId, 'Access key ID'),
    secretAccessKey: str(b.secretAccessKey, 'Secret access key'),
    forcePathStyle: !!b.forcePathStyle,
    prefix: typeof b.prefix === 'string' ? b.prefix.trim() : 'confluo',
    quotaBytes: quotaGb ? Math.round(quotaGb * 1024 ** 3) : null,
    guard: req.user!.role !== 'admin',
  }
  if (secret.endpoint) await assertPublicEndpoint(secret.endpoint, req.user!.role === 'admin')
  res.status(201).json(await createAccount(req.user!.id, 's3', str(b.label, 'Name', { optional: true }) || `S3 · ${secret.bucket}`, secret))
}))

accountsRouter.post('/webdav', h(async (req, res) => {
  const b = req.body ?? {}
  const quotaGb = optNum(b.quotaGb)
  const url = str(b.url, 'URL')
  await assertPublicEndpoint(url, req.user!.role === 'admin')
  const secret = {
    url, username: str(b.username, 'Username'), password: str(b.password, 'Password'),
    basePath: typeof b.basePath === 'string' ? b.basePath.trim() : 'Confluo',
    quotaBytes: quotaGb ? Math.round(quotaGb * 1024 ** 3) : null,
    guard: req.user!.role !== 'admin',
  }
  res.status(201).json(await createAccount(req.user!.id, 'webdav', str(b.label, 'Name', { optional: true }) || `WebDAV · ${new URL(url).host}`, secret))
}))

accountsRouter.post('/local', h(async (req, res) => {
  // Local volumes consume the server's own disk, so only administrators may create them.
  if (req.user!.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'Only administrators can create local volumes')
  const b = req.body ?? {}
  const quotaGb = optNum(b.quotaGb)
  const id = newId()
  let dir = path.join(config.volumesDir, id)
  if (b.path) {
    // Custom directories must live under LOCAL_ROOTS.
    const wanted = path.resolve(String(b.path))
    if (!config.localRoots.some((root) => wanted === root || wanted.startsWith(root + path.sep))) {
      throw badRequest(`The directory must be inside one of LOCAL_ROOTS (${config.localRoots.join(', ') || 'none configured'})`)
    }
    dir = wanted
  }
  const secret = { path: dir, quotaBytes: quotaGb ? Math.round(quotaGb * 1024 ** 3) : null }
  res.status(201).json(await createAccount(req.user!.id, 'local', str(b.label, 'Name', { optional: true }) || 'Disco local', secret, id))
}))

accountsRouter.patch('/:id', h((req, res) => {
  const acc = getAccount(req.user!.id, String(req.params.id))
  if (!acc) throw notFound('Account')
  if (req.body?.label !== undefined) run('UPDATE accounts SET label = ? WHERE id = ?', [str(req.body.label, 'Name', { max: 120 }), acc.id])
  if (req.body?.readOnly !== undefined) run('UPDATE accounts SET read_only = ? WHERE id = ?', [!!req.body.readOnly, acc.id])
  res.json(toView(getAccount(req.user!.id, acc.id)!))
}))

accountsRouter.post('/:id/sync', h(async (req, res) => {
  const acc = getAccount(req.user!.id, String(req.params.id))
  if (!acc) throw notFound('Account')
  await syncQuota(acc)
  res.json(toView(getAccount(req.user!.id, acc.id)!))
}))

/** Imports objects that exist in the provider's app folder but are not indexed yet. */
accountsRouter.post('/:id/import', h(async (req, res) => {
  const acc = getAccount(req.user!.id, String(req.params.id))
  if (!acc) throw notFound('Account')
  let objects
  try {
    objects = await driverFor(acc).list()
  } catch (e) {
    throw new HttpError(502, 'PROVIDER_ERROR', e instanceof Error ? e.message : String(e))
  }
  const known = new Set(all<{ object_key: string }>('SELECT object_key FROM files WHERE account_id = ?', [acc.id]).map((r) => r.object_key))
  let imported = 0
  for (const o of objects) {
    if (known.has(o.key)) continue
    // Encrypted objects left behind by Confluo itself cannot be read without their key: skip them.
    if (o.name.endsWith(`-${OPAQUE_NAME}`)) continue
    // Remote names are untrusted: strip path separators/control characters (zip-slip, spoofing).
    let name: string
    try { name = safeName(displayNameFromKey(o.name)) } catch { name = `importado-${newId().slice(0, 8)}` }
    const t = o.modified ?? now()
    run(`INSERT INTO files (id, user_id, account_id, folder_id, object_key, name, mime, size, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`, [
      newId(), req.user!.id, acc.id, null, o.key, name, cleanMime(o.mime, name), o.size, t, t,
    ])
    imported++
  }
  // Index rows whose object disappeared remotely are reported, not silently deleted.
  const remote = new Set(objects.map((o) => o.key))
  const missing = [...known].filter((k) => !remote.has(k)).length
  await syncQuota(acc)
  if (imported) logActivity(req.user!.id, 'account.import', 'account', acc.id, { imported })
  res.json({ imported, missing, remoteCount: objects.length })
}))

/** Moves every file off this account to the others, e.g. before disconnecting it. */
accountsRouter.post('/:id/evacuate', h(async (req, res) => {
  const acc = getAccount(req.user!.id, String(req.params.id))
  if (!acc) throw notFound('Account')
  const others = getAccounts(req.user!.id).filter((a) => a.id !== acc.id && a.status === 'connected' && !a.read_only)
  if (!others.length) throw badRequest('Connect another account first')
  const files = all<FileRow>('SELECT * FROM files WHERE account_id = ? ORDER BY size DESC', [acc.id])
  let moved = 0
  const failed: string[] = []
  for (const f of files) {
    const target = others
      .map((a) => ({ a, free: a.total_bytes === null ? Infinity : a.total_bytes - a.used_bytes }))
      .filter((x) => x.free >= f.size)
      .sort((x, y) => y.free - x.free)[0]?.a
    if (!target) { failed.push(f.name); continue }
    try {
      await transferFile(f, target)
      target.used_bytes += f.size
      moved++
    } catch {
      failed.push(f.name)
    }
  }
  logActivity(req.user!.id, 'account.evacuate', 'account', acc.id, { moved, failed: failed.length })
  res.json({ moved, failed })
}))

accountsRouter.delete('/:id', h(async (req, res) => {
  const acc = getAccount(req.user!.id, String(req.params.id))
  if (!acc) throw notFound('Account')
  const usage = indexedUsage(acc.id)
  if (usage.count > 0 && req.query.force !== '1') {
    throw new HttpError(409, 'ACCOUNT_HAS_FILES', `This account still holds ${usage.count} files. Move them first or force the removal.`)
  }
  await wipeLocalVolume(acc)
  run('DELETE FROM accounts WHERE id = ?', [acc.id])
  logActivity(req.user!.id, 'account.disconnect', 'account', acc.id, { label: acc.label, provider: acc.provider, filesForgotten: usage.count })
  res.json({ ok: true })
}))

/* ---------------- Storage overview & routing ---------------- */

export const storageRouter = Router()

storageRouter.get('/summary', (req, res) => res.json(storageSummary(req.user!.id)))

storageRouter.get('/routing', (req, res) => res.json({ ...getPolicy(req.user!.id), modes: ROUTING_MODES, kinds: FILE_KINDS }))

storageRouter.put('/routing', h((req, res) => {
  const b = req.body ?? {}
  const mine = new Set(getAccounts(req.user!.id).map((a) => a.id))
  if (!(ROUTING_MODES as readonly string[]).includes(b.mode)) throw badRequest('Unknown routing mode')
  const priority = Array.isArray(b.priority) ? b.priority.filter((id: unknown) => typeof id === 'string' && mine.has(id)) : []
  const rules: RoutingRule[] = Array.isArray(b.rules)
    ? b.rules.filter((r: any) => (FILE_KINDS as readonly string[]).includes(r?.kind) && mine.has(r?.accountId)).map((r: any) => ({ kind: r.kind, accountId: r.accountId }))
    : []
  const reservePercent = Math.max(0, Math.min(50, Math.round(Number(b.reservePercent) || 0)))
  savePolicy(req.user!.id, { mode: b.mode as RoutingMode, priority, rules, reservePercent })
  logActivity(req.user!.id, 'routing.update', 'routing', null, { mode: b.mode })
  res.json(getPolicy(req.user!.id))
}))

storageRouter.get('/duplicates', (req, res) => {
  const groups = all<{ sha256: string; n: number; size: number }>(
    `SELECT sha256, COUNT(*) n, MAX(size) size FROM files WHERE user_id = ? AND deleted_at IS NULL AND sha256 IS NOT NULL
     GROUP BY sha256 HAVING n > 1 ORDER BY size * (n - 1) DESC LIMIT 200`, [req.user!.id],
  )
  res.json(groups.map((g) => ({
    sha256: g.sha256,
    size: g.size,
    wastedBytes: g.size * (g.n - 1),
    files: all<FileRow>('SELECT * FROM files WHERE user_id = ? AND sha256 = ? AND deleted_at IS NULL ORDER BY created_at', [req.user!.id, g.sha256])
      .map((f) => ({ id: f.id, name: f.name, folderId: f.folder_id, accountId: f.account_id, createdAt: f.created_at, kind: kindOf(f.mime, f.name), mime: f.mime })),
  })))
})

const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', zip: 'application/zip',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
export const guessMime = (name: string) => MIME[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream'
