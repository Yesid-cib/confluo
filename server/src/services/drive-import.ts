/**
 * "Pasar desde Google Drive": copies files the user already has in one of their linked Google Drive
 * accounts into Confluo. Each file is stored like a normal upload (encrypted, routed to whichever
 * account of the shared pool has room) and, if asked, the original then goes to the Drive trash.
 * Jobs run in the background, one per user, and report progress for the UI to poll.
 */
import { logActivity, now, one, run } from '../db.js'
import { newId } from '../lib/crypto.js'
import { driverFor, type AccountRow } from '../drivers/index.js'
import type { DriveItem, DriveSource } from '../drivers/gdrive.js'
import { GOOGLE_PROVIDERS } from '../drivers/types.js'
import { HttpError, safeName } from '../lib/http.js'
import { storeFile } from './files.js'
import { guessMime } from '../routes/accounts.js'

export interface ImportJob {
  id: string
  userId: string
  accountId: string
  accountLabel: string
  status: 'scanning' | 'running' | 'done' | 'cancelled' | 'failed'
  /** Confluo folder the files go into (null = My files). */
  folderId: string | null
  deleteOriginal: boolean
  total: number
  done: number
  imported: number
  skipped: number
  bytes: number
  current: string | null
  errors: { name: string; message: string }[]
  /** Native Google documents are converted, so their originals are always kept. */
  keptOriginals: number
  startedAt: string
  finishedAt: string | null
  error: string | null
}

/** Limits that keep one request from turning into an unbounded crawl of someone's whole Drive. */
export const MAX_IMPORT_FILES = 5000
const MAX_DEPTH = 20
const MAX_SELECTION = 500

const jobs = new Map<string, ImportJob>()
const cancelled = new Set<string>()

export function jobView(j: ImportJob) {
  const { userId: _u, ...rest } = j
  return rest
}

export function getJob(userId: string, id: string) {
  const j = jobs.get(id)
  return j && j.userId === userId ? j : undefined
}

export function listJobs(userId: string) {
  return [...jobs.values()].filter((j) => j.userId === userId).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 10)
}

export function cancelJob(userId: string, id: string) {
  const j = getJob(userId, id)
  if (j && (j.status === 'scanning' || j.status === 'running')) cancelled.add(id)
  return j
}

/** Finished jobs are forgotten after an hour so the map cannot grow forever. */
function prune() {
  const cutoff = Date.now() - 60 * 60_000
  for (const [id, j] of jobs) if (j.finishedAt && Date.parse(j.finishedAt) < cutoff) jobs.delete(id)
}

export function googleDriver(userId: string, accountId: string) {
  const acc = one<AccountRow>(`SELECT * FROM accounts WHERE id = ? AND user_id = ?`, [accountId, userId])
  if (!acc) throw new HttpError(404, 'NOT_FOUND', 'Storage account not found')
  if (!(GOOGLE_PROVIDERS as readonly string[]).includes(acc.provider)) throw new HttpError(400, 'NOT_GOOGLE', 'That account is not a Google Drive account')
  return { acc, driver: driverFor(acc) as unknown as DriveSource }
}

interface Planned { item: DriveItem; folderId: string | null }

/** Finds or creates the Confluo folder `name` inside `parentId` (reused when the import runs again). */
function ensureFolder(ownerId: string, parentId: string | null, rawName: string) {
  let name: string
  try { name = safeName(rawName) } catch { name = 'Carpeta' }
  const existing = one<{ id: string }>(
    `SELECT id FROM folders WHERE user_id = ? AND parent_id IS ? AND name = ? AND deleted_at IS NULL LIMIT 1`, [ownerId, parentId, name],
  )
  if (existing) return existing.id
  const id = newId()
  const t = now()
  run('INSERT INTO folders (id, user_id, parent_id, name, created_at, updated_at) VALUES (?,?,?,?,?,?)', [id, ownerId, parentId, name, t, t])
  return id
}

function fileName(item: DriveItem) {
  let name = item.name || 'archivo'
  if (item.exportAs && !name.toLowerCase().endsWith(`.${item.exportAs.ext}`)) name += `.${item.exportAs.ext}`
  try { return safeName(name) } catch { return `importado-${newId().slice(0, 8)}${item.exportAs ? `.${item.exportAs.ext}` : ''}` }
}

export function startImport(opts: {
  userId: string; ownerId: string; actorId: string; accountId: string; itemIds: string[]; folderId: string | null; deleteOriginal: boolean
}) {
  prune()
  const busy = [...jobs.values()].find((j) => j.userId === opts.userId && (j.status === 'scanning' || j.status === 'running'))
  if (busy) throw new HttpError(409, 'IMPORT_RUNNING', 'An import is already running. Wait for it to finish or cancel it.')
  const ids = [...new Set(opts.itemIds)]
  if (!ids.length) throw new HttpError(400, 'VALIDATION', 'Choose at least one file or folder')
  if (ids.length > MAX_SELECTION) throw new HttpError(400, 'VALIDATION', `Choose at most ${MAX_SELECTION} items at once`)
  if (!ids.every((id) => id.length > 0 && id.length <= 2000)) throw new HttpError(400, 'VALIDATION', 'Invalid Google Drive id')
  const { acc, driver } = googleDriver(opts.userId, opts.accountId)

  const job: ImportJob = {
    id: newId(), userId: opts.userId, accountId: acc.id, accountLabel: acc.label, status: 'scanning', folderId: opts.folderId,
    deleteOriginal: opts.deleteOriginal, total: 0, done: 0, imported: 0, skipped: 0, bytes: 0, current: null,
    errors: [], keptOriginals: 0, startedAt: now(), finishedAt: null, error: null,
  }
  jobs.set(job.id, job)
  void run_(job, driver, opts, ids).catch((e) => {
    job.status = 'failed'
    job.error = e instanceof Error ? e.message : String(e)
    job.finishedAt = now()
  })
  return job
}

async function run_(job: ImportJob, driver: DriveSource, opts: { ownerId: string; actorId: string; folderId: string | null; deleteOriginal: boolean }, ids: string[]) {
  const stop = () => cancelled.has(job.id)
  const hidden = await driver.appFolderId()
  const plan: Planned[] = []

  // 1. Work out the full list first (folders are walked and mirrored), so progress has a total.
  const walk = async (item: DriveItem, folderId: string | null, depth: number) => {
    if (stop() || item.id === hidden) return
    if (!item.folder) {
      if (!item.importable) { job.errors.push({ name: item.name, message: 'This kind of Google document cannot be exported' }); return }
      if (plan.length >= MAX_IMPORT_FILES) throw new HttpError(400, 'TOO_MANY', `More than ${MAX_IMPORT_FILES} files: import fewer folders at once`)
      plan.push({ item, folderId })
      job.total = plan.length
      return
    }
    if (depth > MAX_DEPTH) { job.errors.push({ name: item.name, message: 'Too many folder levels' }); return }
    const target = ensureFolder(opts.ownerId, folderId, item.name)
    for (const child of await driver.children(item.id)) await walk(child, target, depth + 1)
  }
  for (const id of ids) {
    try {
      await walk(await driver.item(id), opts.folderId, 0)
    } catch (e) {
      if (e instanceof HttpError && e.code === 'TOO_MANY') throw e
      job.errors.push({ name: id, message: e instanceof Error ? e.message : String(e) })
    }
    if (stop()) break
  }

  // 2. Copy one file at a time: Drive → (encrypt) → whichever pool account routing picks.
  job.status = stop() ? 'cancelled' : 'running'
  for (const { item, folderId } of plan) {
    if (stop()) { job.status = 'cancelled'; break }
    const name = fileName(item)
    job.current = name
    try {
      // Running the import twice does not duplicate files: same name and size in the same folder = done.
      const dup = item.size !== null && one(
        `SELECT 1 FROM files WHERE user_id = ? AND folder_id IS ? AND name = ? AND size = ? AND deleted_at IS NULL`, [opts.ownerId, folderId, name, item.size],
      )
      if (dup) {
        job.skipped++
      } else {
        const stream = await driver.read(item)
        const mime = item.exportAs?.mime ?? (item.mimeType && !item.mimeType.startsWith('application/vnd.google-apps') ? item.mimeType : guessMime(name))
        const file = await storeFile({
          ownerId: opts.ownerId, actorId: opts.actorId, stream, name, mime: safeMime(mime, name),
          sizeHint: item.exportAs ? null : item.size, estimate: item.size ?? 10 * 1024 * 1024, folderId, abortOnError: true,
        })
        job.imported++
        job.bytes += file.size
      }
      if (opts.deleteOriginal) {
        if (item.exportAs) job.keptOriginals++
        else await driver.trash(item.id)
      }
    } catch (e) {
      job.errors.push({ name, message: e instanceof HttpError ? e.message : e instanceof Error ? e.message : String(e) })
    }
    job.done++
  }
  job.current = null
  if (job.status !== 'cancelled') job.status = 'done'
  job.finishedAt = now()
  cancelled.delete(job.id)
  logActivity(opts.actorId, 'drive.import', 'account', job.accountId, {
    imported: job.imported, skipped: job.skipped, failed: job.errors.length, bytes: job.bytes, moved: opts.deleteOriginal,
  })
}

function safeMime(mime: string, name: string) {
  const t = mime.toLowerCase()
  return t.length <= 100 && /^[a-z0-9][\w.+-]*\/[\w.+-]+$/.test(t) ? t : guessMime(name)
}
