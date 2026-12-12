import { Router } from 'express'
import { now, run } from '../db.js'
import { newId } from '../lib/crypto.js'
import { HttpError, badRequest, h, notFound, q, safeName } from '../lib/http.js'
import { cancelJob, getJob, googleDriver, jobView, listJobs, startImport } from '../services/drive-import.js'
import { resolveTarget } from './uploads.js'
import { RateLimiter } from '../lib/limit.js'
import { tooMany } from './auth.js'

/** Browse the user's own Google Drive and bring files from it into Confluo. */
export const driveRouter = Router()

const providerError = (e: unknown) =>
  e instanceof HttpError ? e : new HttpError(502, 'PROVIDER_ERROR', e instanceof Error ? e.message : String(e))

driveRouter.get('/imports', (req, res) => {
  res.json(listJobs(req.user!.id).map(jobView))
})

driveRouter.get('/imports/:jobId', (req, res) => {
  const job = getJob(req.user!.id, String(req.params.jobId))
  if (!job) throw notFound('Import')
  res.json(jobView(job))
})

driveRouter.post('/imports/:jobId/cancel', (req, res) => {
  const job = cancelJob(req.user!.id, String(req.params.jobId))
  if (!job) throw notFound('Import')
  res.json(jobView(job))
})

const browseLimit = new RateLimiter(120, 60_000)

driveRouter.get('/:accountId/browse', h(async (req, res) => {
  if (browseLimit.blocked(req.user!.id)) throw tooMany()
  browseLimit.hit(req.user!.id)
  const { driver } = googleDriver(req.user!.id, String(req.params.accountId))
  try {
    res.json(await driver.browse(q(req.query.parent) || 'root', q(req.query.pageToken) || ''))
  } catch (e) {
    throw providerError(e)
  }
}))

driveRouter.post('/:accountId/import', h((req, res) => {
  const b = req.body ?? {}
  if (!Array.isArray(b.items) || !b.items.every((x: unknown) => typeof x === 'string')) throw badRequest('items must be a list of Google Drive ids')
  let target = resolveTarget(req, typeof b.folderId === 'string' && b.folderId ? b.folderId : null)
  // Optionally put everything inside a new folder (e.g. "Desde Google Drive").
  let created: string | null = null
  if (typeof b.newFolder === 'string' && b.newFolder.trim()) {
    created = newId()
    const t = now()
    run('INSERT INTO folders (id, user_id, parent_id, name, created_at, updated_at) VALUES (?,?,?,?,?,?)', [created, target.ownerId, target.folderId, safeName(b.newFolder), t, t])
    target = { ownerId: target.ownerId, folderId: created }
  }
  try {
    const job = startImport({
      userId: req.user!.id, ownerId: target.ownerId, actorId: req.user!.id, accountId: String(req.params.accountId),
      itemIds: b.items, folderId: target.folderId, deleteOriginal: b.deleteOriginal === true,
    })
    res.status(202).json(jobView(job))
  } catch (e) {
    if (created) run('DELETE FROM folders WHERE id = ?', [created])
    throw e
  }
}))
