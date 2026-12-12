import crypto from 'node:crypto'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { pipeline as link } from 'node:stream'
import type { Request, Response } from 'express'
import { config } from '../config.js'
import { all, logActivity, now, one, run } from '../db.js'
import { driverFor, type AccountRow } from '../drivers/index.js'
import { HttpError, contentDisposition, safeName } from '../lib/http.js'
import { newId } from '../lib/crypto.js'
import { decryptStream, encryptStream, encryptedRange, encryptedSize, newFileKey, unwrapFileKey } from '../lib/filecrypt.js'
import { adjustUsage, getAccount } from './accounts.js'
import type { FileRow, FolderRow } from './access.js'
import { inFlight, kindOf, reserve, selectAccount } from './routing.js'

/**
 * API view of a file. Pass the viewer's id: people who see the file through an invite get the owner's
 * name instead of the owner's storage account (its label is often a private email address), and no
 * content hash or share-link status.
 */
export function fileView(f: FileRow, extra: Record<string, unknown> = {}, viewerId?: string) {
  const foreign = viewerId !== undefined && viewerId !== f.user_id
  const tags = all<{ tag: string }>('SELECT tag FROM file_tags WHERE file_id = ? ORDER BY tag', [f.id]).map((t) => t.tag)
  const account = foreign
    ? { label: one<{ name: string }>('SELECT name FROM users WHERE id = ?', [f.user_id])?.name ?? '?', provider: 'shared' }
    : one<{ label: string; provider: string }>('SELECT label, provider FROM accounts WHERE id = ?', [f.account_id])
  const shared = !foreign && one<{ c: number }>(`SELECT COUNT(*) c FROM shares WHERE target_type='file' AND target_id = ? AND revoked_at IS NULL`, [f.id])!.c > 0
  return {
    id: f.id,
    name: f.name,
    mime: f.mime,
    kind: kindOf(f.mime, f.name),
    size: f.size,
    sha256: foreign ? null : f.sha256,
    folderId: f.folder_id,
    accountId: foreign ? null : f.account_id,
    accountLabel: account?.label ?? '?',
    provider: account?.provider ?? '?',
    encrypted: !!f.enc,
    starred: !!f.starred,
    description: f.description,
    tags,
    shared,
    ownerId: f.user_id,
    createdAt: f.created_at,
    updatedAt: f.updated_at,
    openedAt: f.opened_at,
    deletedAt: f.deleted_at,
    ...extra,
  }
}

export function folderView(f: FolderRow, extra: Record<string, unknown> = {}) {
  const counts = one<{ files: number; folders: number }>(
    `SELECT (SELECT COUNT(*) FROM files WHERE folder_id = ? AND deleted_at IS NULL) files,
            (SELECT COUNT(*) FROM folders WHERE parent_id = ? AND deleted_at IS NULL) folders`, [f.id, f.id],
  )!
  return {
    id: f.id, name: f.name, parentId: f.parent_id, color: f.color, icon: f.icon, starred: !!f.starred, ownerId: f.user_id,
    createdAt: f.created_at, updatedAt: f.updated_at, deletedAt: f.deleted_at, itemCount: counts.files + counts.folders, ...extra,
  }
}

/** Counts bytes, hashes and enforces the size limit while data flows to the provider. */
function meter(limit: number) {
  const hash = crypto.createHash('sha256')
  let bytes = 0
  const t = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      bytes += chunk.length
      if (bytes > limit) return cb(new HttpError(413, 'TOO_LARGE', `File exceeds the ${limit} byte limit`))
      hash.update(chunk)
      cb(null, chunk)
    },
  })
  return { stream: t, result: () => ({ bytes, sha256: hash.digest('hex') }) }
}

/**
 * What providers see of an encrypted file: a random object name and a generic type. The real name,
 * type and content stay on this server; only the (padded-to-64-KiB-records) size is visible.
 */
export const OPAQUE_NAME = 'confluo.bin'
export const OPAQUE_MIME = 'application/octet-stream'

export interface StoreInput {
  ownerId: string
  actorId: string
  stream: Readable
  name: string
  mime: string
  sizeHint: number | null
  /** Rough size used only for routing when the exact size is unknown (e.g. multipart). */
  estimate?: number
  folderId: string | null
  accountId?: string | null
  /** The input comes from a storage provider: on any failure close it rather than draining it. */
  abortOnError?: boolean
}

export async function storeFile(input: StoreInput): Promise<FileRow> {
  try {
    return await storeFileInner(input)
  } catch (e) {
    if (input.abortOnError) input.stream.destroy()
    throw e
  }
}

async function storeFileInner(input: StoreInput): Promise<FileRow> {
  const name = safeName(input.name)
  const mime = input.mime || 'application/octet-stream'
  const estimate = input.sizeHint ?? input.estimate ?? 0
  let account: AccountRow | null | undefined
  if (input.accountId) {
    account = getAccount(input.ownerId, input.accountId)
    if (!account) throw new HttpError(404, 'NOT_FOUND', 'Storage account not found')
    if (account.read_only) throw new HttpError(400, 'READ_ONLY', 'That account is read-only')
    if (account.status !== 'connected') throw new HttpError(400, 'ACCOUNT_UNAVAILABLE', 'That account is not connected')
  } else {
    account = await selectAccount(input.ownerId, estimate, mime, name)
  }
  if (!account) {
    input.stream.resume()
    throw new HttpError(507, 'NO_SPACE', 'No connected storage account has enough free space. Connect one in Storage.')
  }
  // Never write past the account's quota, whether it was picked by routing or chosen explicitly.
  const free = account.total_bytes === null ? Infinity : Math.max(0, account.total_bytes - account.used_bytes - (inFlight(input.ownerId).get(account.id) ?? 0))
  if (estimate > free) {
    input.stream.resume()
    throw new HttpError(507, 'NO_SPACE', `${account.label} does not have enough free space`)
  }
  const release = reserve(input.ownerId, account.id, estimate)
  const m = meter(Math.min(config.maxUploadBytes, input.sizeHint !== null ? input.sizeHint : Infinity, free))
  try {
    const metered = input.stream.pipe(m.stream)
    input.stream.on('error', (e) => metered.destroy(e))
    // Content is encrypted here, before it leaves the server: providers only ever store ciphertext.
    const fileKey = config.encryptFiles ? newFileKey() : null
    let body: Readable = metered
    if (fileKey) {
      body = metered.pipe(encryptStream(fileKey.key))
      metered.on('error', (e) => body.destroy(e))
    }
    const { key } = await driverFor(account).upload({
      stream: body, name: fileKey ? OPAQUE_NAME : name, mime: fileKey ? OPAQUE_MIME : mime,
      size: input.sizeHint === null ? null : fileKey ? encryptedSize(input.sizeHint) : input.sizeHint,
    })
    const { bytes, sha256 } = m.result()
    if (input.sizeHint !== null && bytes !== input.sizeHint) {
      await driverFor(account).remove(key).catch(() => undefined)
      throw new HttpError(400, 'SIZE_MISMATCH', `Upload ended early (${bytes} of ${input.sizeHint} bytes)`)
    }
    const id = newId()
    const t = now()
    run(`INSERT INTO files (id, user_id, account_id, folder_id, object_key, name, mime, size, sha256, enc, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, [id, input.ownerId, account.id, input.folderId, key, name, mime, bytes, sha256, fileKey?.wrapped ?? null, t, t])
    adjustUsage(account.id, bytes)
    logActivity(input.actorId, 'file.upload', 'file', id, { name, size: bytes, account: account.label })
    return one<FileRow>('SELECT * FROM files WHERE id = ?', [id])!
  } catch (e) {
    if (e instanceof HttpError) throw e
    const msg = e instanceof Error ? e.message : String(e)
    throw new HttpError(502, 'PROVIDER_ERROR', `${account.label}: ${msg}`)
  } finally {
    release()
  }
}

const INLINE = new RegExp('^(' + [
  'image/(png|apng|jpeg|pjpeg|gif|webp|avif|bmp|x-ms-bmp|x-icon|vnd\\.microsoft\\.icon|heic|heif|tiff)',
  'video/(mp4|webm|ogg|quicktime|x-matroska|3gpp|mpeg)',
  'audio/(mpeg|mp3|mp4|x-m4a|m4a|ogg|opus|wav|wave|x-wav|webm|flac|x-flac|aac|3gpp)',
  'application/(pdf|json)', 'text/(plain|csv|markdown)',
].join('|') + ')$')
export const inlineSafe = (mime: string) => INLINE.test(String(mime).toLowerCase())

function parseRange(header: string | undefined, size: number) {
  if (!header || size === 0) return null
  const m = header.match(/^bytes=(\d*)-(\d*)$/)
  if (!m) return null
  let start: number, end: number
  if (m[1] === '') {
    const suffix = Number(m[2])
    if (!suffix) return null
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  if (start > end || start >= size) return 'invalid' as const
  return { start, end }
}

export async function sendFile(req: Request, res: Response, file: FileRow, opts: { download: boolean }) {
  const account = one<AccountRow>('SELECT * FROM accounts WHERE id = ?', [file.account_id])
  if (!account) throw new HttpError(410, 'GONE', 'The storage account of this file was removed')
  const range = parseRange(req.headers.range, file.size)
  if (range === 'invalid') {
    res.status(416).setHeader('Content-Range', `bytes */${file.size}`)
    return res.end()
  }
  // Only types a browser displays without running anything are served inline; everything else
  // (HTML, SVG, XML, scripts, unknown types...) can only be downloaded, as an opaque file.
  const risky = !inlineSafe(file.mime)
  const download = opts.download || risky
  res.setHeader('Accept-Ranges', 'bytes')
  res.setHeader('Content-Type', risky ? 'application/octet-stream' : file.mime)
  res.setHeader('Content-Disposition', contentDisposition(download ? 'attachment' : 'inline', file.name))
  res.setHeader('X-Content-Type-Options', 'nosniff')
  // PDF viewers refuse to run in sandboxed documents, and PDFs are not executed as HTML anyway.
  if (file.mime !== 'application/pdf') res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox")
  res.setHeader('Cache-Control', 'private, max-age=300')
  // Keyed so the header cannot be used to confirm a guess of the file's content hash.
  res.setHeader('ETag', `"${crypto.createHmac('sha256', config.sessionSecret).update(`${file.id}:${file.sha256 ?? ''}`).digest('base64url').slice(0, 27)}"`)
  if (req.method === 'HEAD') {
    res.setHeader('Content-Length', String(file.size))
    return res.end()
  }
  let stream: Readable
  try {
    stream = await openContent(file, account, range ?? undefined)
  } catch (e) {
    throw new HttpError(502, 'PROVIDER_ERROR', `${account.label}: ${e instanceof Error ? e.message : e}`)
  }
  if (range) {
    res.status(206)
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${file.size}`)
    res.setHeader('Content-Length', String(range.end - range.start + 1))
  } else {
    res.setHeader('Content-Length', String(file.size))
  }
  await pipeline(stream, res).catch(() => undefined)
}

/**
 * Plaintext content of a file (or of a byte range of it), decrypting and verifying when the file is
 * stored encrypted. Every reader of file contents goes through here.
 */
export async function openContent(file: FileRow, account?: AccountRow, range?: { start: number; end: number }): Promise<Readable> {
  account ??= one<AccountRow>('SELECT * FROM accounts WHERE id = ?', [file.account_id])
  if (!account) throw new HttpError(410, 'GONE', 'The storage account of this file was removed')
  if (!file.enc) return driverFor(account).download(file.object_key, range)
  const start = range?.start ?? 0
  const end = range?.end ?? file.size - 1
  const key = unwrapFileKey(file.enc)
  if (file.size === 0) {
    const raw = await driverFor(account).download(file.object_key)
    return link(raw, decryptStream(key, 0, 0, 0, -1), () => undefined)
  }
  const r = encryptedRange(file.size, start, end)
  const whole = r.start === 0 && r.end === encryptedSize(file.size) - 1
  const raw = await driverFor(account).download(file.object_key, whole ? undefined : { start: r.start, end: r.end })
  // Linked both ways: an error upstream reaches the reader, and a reader that goes away stops the provider.
  return link(raw, decryptStream(key, file.size, r.first, start, end), () => undefined)
}

/** Removes the stored bytes and the index row. */
export async function purgeFile(file: FileRow) {
  const account = one<AccountRow>('SELECT * FROM accounts WHERE id = ?', [file.account_id])
  if (account) {
    await driverFor(account).remove(file.object_key)
    adjustUsage(account.id, -file.size)
  }
  run('DELETE FROM files WHERE id = ?', [file.id])
  run(`UPDATE shares SET revoked_at = ? WHERE target_type = 'file' AND target_id = ? AND revoked_at IS NULL`, [now(), file.id])
}

/** Moves the bytes of a file to another storage account (streamed, never buffered on disk). */
export async function transferFile(file: FileRow, target: AccountRow) {
  if (target.id === file.account_id) return file
  const source = one<AccountRow>('SELECT * FROM accounts WHERE id = ?', [file.account_id])!
  if (target.total_bytes !== null && target.total_bytes - target.used_bytes < file.size) {
    throw new HttpError(507, 'NO_SPACE', `${target.label} does not have enough free space`)
  }
  const stream = await driverFor(source).download(file.object_key)
  // Raw copy: an encrypted object stays encrypted with the same key.
  const { key } = await driverFor(target).upload({
    stream, name: file.enc ? OPAQUE_NAME : file.name, mime: file.enc ? OPAQUE_MIME : file.mime, size: file.enc ? encryptedSize(file.size) : file.size,
  }).catch((e) => { stream.destroy(); throw e })
  run('UPDATE files SET account_id = ?, object_key = ?, updated_at = ? WHERE id = ?', [target.id, key, now(), file.id])
  adjustUsage(target.id, file.size)
  adjustUsage(source.id, -file.size)
  await driverFor(source).remove(file.object_key).catch((e) => console.warn('[transfer] could not remove source object', e))
  return one<FileRow>('SELECT * FROM files WHERE id = ?', [file.id])!
}
