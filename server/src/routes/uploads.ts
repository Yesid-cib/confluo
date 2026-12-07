import Busboy from 'busboy'
import { Router, type Request } from 'express'
import { config } from '../config.js'
import { HttpError, badRequest, h, q } from '../lib/http.js'
import { loadFolder } from '../services/access.js'
import { fileView, storeFile } from '../services/files.js'
import { guessMime } from './accounts.js'

export const uploadsRouter = Router()

/** Accepts only well-formed "type/subtype" values (no parameters, control characters or injection). */
export function cleanMime(type: string | undefined, name: string) {
  const t = String(type ?? '').split(';')[0].trim().toLowerCase()
  return t && t !== 'application/octet-stream' && t.length <= 100 && /^[a-z0-9][\w.+-]*\/[\w.+-]+$/.test(t) ? t : guessMime(name)
}

export function resolveTarget(req: Request, folderId: string | null) {
  if (!folderId) return { ownerId: req.user!.id, folderId: null }
  const { folder } = loadFolder(req.user!, folderId, 'editor')
  if (folder.deleted_at) throw badRequest('Target folder is in the trash')
  return { ownerId: folder.user_id, folderId: folder.id }
}

/**
 * Raw streaming upload: the request body is the file itself.
 * Headers: X-File-Name (URI encoded), Content-Type, Content-Length. Query: folderId, accountId.
 */
uploadsRouter.post('/', h(async (req, res) => {
  const rawName = req.headers['x-file-name']
  if (typeof rawName !== 'string' || !rawName) throw badRequest('X-File-Name header is required')
  let name: string
  try { name = decodeURIComponent(rawName) } catch { throw badRequest('X-File-Name must be URI encoded') }
  const length = req.headers['content-length'] ? Number(req.headers['content-length']) : null
  if (length === null) throw new HttpError(411, 'LENGTH_REQUIRED', 'Content-Length is required')
  if (length > config.maxUploadBytes) throw new HttpError(413, 'TOO_LARGE', 'File is larger than the server limit')
  const target = resolveTarget(req, q(req.query.folderId) || null)
  const file = await storeFile({
    ownerId: target.ownerId, actorId: req.user!.id, stream: req, name,
    mime: cleanMime(req.headers['content-type'], name),
    sizeHint: length, folderId: target.folderId,
    accountId: target.ownerId === req.user!.id ? q(req.query.accountId) || null : null,
  })
  res.status(201).json(fileView(file, {}, req.user!.id))
}))

/**
 * multipart/form-data upload used by the public API (curl -F file=@...).
 * Optional text fields sent before the files: folderId, accountId.
 */
export function multipartUpload(req: Request): Promise<{ files: any[]; errors: { name: string; message: string }[] }> {
  return new Promise((resolve, reject) => {
    if (!String(req.headers['content-type']).includes('multipart/form-data')) return reject(badRequest('multipart/form-data required'))
    const bb = Busboy({ headers: req.headers, limits: { files: 50, fileSize: config.maxUploadBytes + 1, fields: 20, fieldSize: 4096 } })
    const fields: Record<string, string> = { folderId: q(req.query.folderId) ?? '', accountId: q(req.query.accountId) ?? '' }
    const files: any[] = []
    const errors: { name: string; message: string }[] = []
    const jobs: Promise<void>[] = []
    // fileSize is limit + 1 so an oversize file overflows storeFile's own byte meter, which aborts the
    // upload before anything is indexed (busboy alone would silently hand over a truncated file).
    // Uploads inside one request run one after another, so the total length is a fair routing estimate.
    let chain = Promise.resolve()
    const estimate = Number(req.headers['content-length'] || 0)
    bb.on('field', (name, value) => { fields[name] = value })
    bb.on('file', (_field, stream, info) => {
      const job = chain.then(async () => {
        try {
          const target = resolveTarget(req, fields.folderId || null)
          const file = await storeFile({
            ownerId: target.ownerId, actorId: req.user!.id, stream, name: info.filename || 'upload',
            mime: cleanMime(info.mimeType, info.filename || ''),
            sizeHint: null, estimate, folderId: target.folderId,
            // Only the owner chooses which of their accounts stores a file.
            accountId: target.ownerId === req.user!.id ? fields.accountId || null : null,
          })
          if ((stream as any).truncated) throw new HttpError(413, 'TOO_LARGE', 'File is larger than the server limit')
          files.push(fileView(file, {}, req.user!.id))
        } catch (e) {
          stream.resume()
          errors.push({ name: info.filename ?? 'upload', message: e instanceof Error ? e.message : String(e) })
        }
      })
      chain = job
      jobs.push(job)
    })
    bb.on('error', reject)
    bb.on('close', () => { Promise.all(jobs).then(() => resolve({ files, errors }), reject) })
    req.pipe(bb)
  })
}

uploadsRouter.post('/multipart', h(async (req, res) => {
  const result = await multipartUpload(req)
  res.status(result.files.length ? 201 : 400).json(result)
}))
