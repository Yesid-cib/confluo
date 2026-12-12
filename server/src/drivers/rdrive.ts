/**
 * Google Drive through rclone ("Google Drive (este equipo)"): no Google Cloud project needed.
 * Confluo's objects live in the "Confluo" folder of the user's Drive, always encrypted by Confluo
 * before they leave this device.
 */
import type { Readable } from 'node:stream'
import { RCLONE_REMOTE, RCLONE_SHARED, rcloneRun, rcloneStream } from '../lib/rclone.js'
import { GOOGLE_EXPORTS, type DriveItem, type DriveSource } from './gdrive.js'
import { objectKeyFor, type ByteRange, type Quota, type RemoteObject, type StorageDriver, type UploadInput } from './types.js'

export interface RDriveSecret {
  /** rclone's OAuth token (JSON), stored encrypted in Confluo's database. */
  token: string
  email?: string
  /** Google's stable id for the account (Drive "permissionId"). */
  permissionId?: string
}

const APP = 'Confluo'
const KEY = /^[\w.\- ()[\]]{1,200}$/
/** Item ids are "p:<path in My Drive>" or "s:<path in Shared with me>". */
const PATH_ID = /^[ps]:/

function splitId(id: string) {
  if (typeof id !== 'string' || id.length > 2000 || !PATH_ID.test(id)) throw new Error('Invalid Google Drive id')
  const path = id.slice(2)
  if (/[\u0000-\u001f\u007f]/.test(path) || path.startsWith('/') || path.split('/').some((p) => p === '..' || p === '.')) throw new Error('Invalid Google Drive id')
  // Confluo's own folder holds the encrypted pieces of your files: never offered as "your" files.
  if (id[0] === 'p' && path.split('/').filter(Boolean)[0] === APP) throw new Error('Invalid Google Drive id')
  return { remote: id[0] === 's' ? RCLONE_SHARED : RCLONE_REMOTE, path, prefix: id.slice(0, 2) }
}

const join = (a: string, b: string) => (a ? `${a}/${b}` : b)

interface LsEntry { Path: string; Name: string; Size: number; MimeType?: string; ModTime?: string; IsDir: boolean }

/** Google's own formats are exported by rclone with an office extension and unknown size (-1). */
const EXPORT_MIMES = new Set(Object.values(GOOGLE_EXPORTS).map((e) => e.mime))

function toItem(prefix: string, parent: string, e: LsEntry): DriveItem {
  const native = !e.IsDir && e.Size < 0
  const ext = e.Name.split('.').pop()?.toLowerCase() ?? ''
  return {
    id: prefix + join(parent, e.Name),
    name: e.Name,
    mimeType: e.IsDir ? 'application/vnd.google-apps.folder' : e.MimeType || 'application/octet-stream',
    folder: e.IsDir,
    size: e.IsDir || native ? null : e.Size,
    modifiedTime: e.ModTime ?? null,
    // The name already carries the export extension, so nothing is added on import.
    exportAs: native ? { mime: e.MimeType && EXPORT_MIMES.has(e.MimeType) ? e.MimeType : 'application/octet-stream', ext } : null,
    importable: true,
  }
}

export class RDriveDriver implements StorageDriver, DriveSource {
  constructor(private secret: RDriveSecret) {}

  private run(args: string[], input?: Readable, timeoutMs?: number) {
    return rcloneRun(this.secret.token, args, input, timeoutMs)
  }

  private obj(key: string) {
    if (!KEY.test(key)) throw new Error('Invalid object key')
    return `${RCLONE_REMOTE}:${APP}/${key}`
  }

  async upload({ stream, name, size }: UploadInput) {
    const key = objectKeyFor(name)
    const args = ['rcat', this.obj(key)]
    if (size !== null) args.push('--size', String(size))
    await this.run(args, stream, 24 * 60 * 60_000)
    return { key }
  }

  async download(key: string, range?: ByteRange) {
    const args = ['cat', this.obj(key)]
    if (range) args.push('--offset', String(range.start), '--count', String(range.end - range.start + 1))
    return rcloneStream(this.secret.token, args)
  }

  async remove(key: string) {
    try {
      await this.run(['deletefile', this.obj(key), '--drive-use-trash=false'])
    } catch (e) {
      if (!/not found|doesn't exist|object not found/i.test(String((e as Error).message))) throw e
    }
  }

  async quota(): Promise<Quota> {
    const a = JSON.parse(await this.run(['about', `${RCLONE_REMOTE}:`, '--json'], undefined, 60_000)) as { total?: number; used?: number; free?: number; other?: number; trashed?: number }
    // "used" in Google's sense counts Drive, Gmail and Photos: total − free covers all of it.
    if (a.total !== undefined && a.free !== undefined) return { total: a.total, used: a.total - a.free }
    return { total: a.total ?? null, used: (a.used ?? 0) + (a.other ?? 0) + (a.trashed ?? 0) }
  }

  async list(): Promise<RemoteObject[]> {
    let out: LsEntry[] = []
    try {
      out = JSON.parse(await this.run(['lsjson', `${RCLONE_REMOTE}:${APP}`, '--files-only'])) as LsEntry[]
    } catch (e) {
      if (/directory not found/i.test(String((e as Error).message))) return []
      throw e
    }
    return out.filter((e) => e.Size >= 0).map((e) => ({ key: e.Name, name: e.Name, size: e.Size, mime: e.MimeType, modified: e.ModTime }))
  }

  async test() {
    await this.quota()
    await this.run(['mkdir', `${RCLONE_REMOTE}:${APP}`], undefined, 60_000)
  }

  /* ---- Browsing the user's own Drive ---- */

  async appFolderId() {
    return `p:${APP}`
  }

  async item(id: string): Promise<DriveItem> {
    const { remote, path, prefix } = splitId(id)
    if (!path) return { id, name: prefix === 's:' ? 'Shared with me' : 'My Drive', mimeType: 'application/vnd.google-apps.folder', folder: true, size: null, modifiedTime: null, exportAs: null, importable: true }
    const e = JSON.parse(await this.run(['lsjson', `${remote}:${path}`, '--stat'], undefined, 60_000)) as LsEntry
    const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    return toItem(prefix, parent, { ...e, Name: path.split('/').pop()! })
  }

  async browse(parent: string, _pageToken = '') {
    const id = parent === 'root' ? 'p:' : parent === 'shared' ? 's:' : parent
    const { remote, path, prefix } = splitId(id)
    const entries = JSON.parse(await this.run(['lsjson', `${remote}:${path}`], undefined, 120_000)) as LsEntry[]
    const items = entries
      .filter((e) => !(prefix === 'p:' && path === '' && e.IsDir && e.Name === APP))
      .map((e) => toItem(prefix, path, e))
      .sort((a, b) => (a.folder === b.folder ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) : a.folder ? -1 : 1))
    return { items, nextPageToken: null }
  }

  async children(parent: string) {
    return (await this.browse(parent)).items
  }

  async read(item: DriveItem): Promise<Readable> {
    const { remote, path } = splitId(item.id)
    return rcloneStream(this.secret.token, ['cat', `${remote}:${path}`])
  }

  async trash(id: string) {
    const { remote, path } = splitId(id)
    if (!path) throw new Error('Invalid Google Drive id')
    await this.run(['deletefile', `${remote}:${path}`, '--drive-use-trash=true'], undefined, 60_000)
  }
}

/** Who signed in: Google's Drive "about" answers with the account's email and stable id. */
export async function googleIdentity(token: string) {
  const access = (JSON.parse(token) as { access_token: string }).access_token
  const res = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName,permissionId)', { headers: { authorization: `Bearer ${access}` } })
  if (!res.ok) throw new Error(`Google answered ${res.status}`)
  const u = ((await res.json()) as any).user ?? {}
  if (typeof u.emailAddress !== 'string' || typeof u.permissionId !== 'string') throw new Error('Google did not say which account signed in')
  return { email: u.emailAddress.toLowerCase(), name: typeof u.displayName === 'string' ? u.displayName : u.emailAddress, permissionId: u.permissionId as string }
}
