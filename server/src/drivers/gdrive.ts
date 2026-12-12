import { Readable } from 'node:stream'
import { getGoogleConfig } from '../services/google-config.js'
import type { ByteRange, Quota, RemoteObject, StorageDriver, UploadInput } from './types.js'

export interface GDriveSecret {
  refreshToken: string
  accessToken?: string
  expiresAt?: number
  folderId?: string
  email?: string
}

const API = 'https://www.googleapis.com/drive/v3'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files'
export const APP_FOLDER = 'Confluo'
const CHUNK = 8 * 1024 * 1024 // must be a multiple of 256 KiB

async function googleError(res: Response, what: string) {
  let detail = ''
  try {
    const body = (await res.json()) as any
    detail = body?.error?.message || body?.error_description || body?.error || ''
  } catch { /* ignore */ }
  return new Error(`Google Drive ${what} failed (${res.status})${detail ? `: ${detail}` : ''}`)
}

export async function exchangeRefreshToken(refreshToken: string) {
  const cfg = getGoogleConfig()
  if (!cfg) throw new Error('Google OAuth is not configured')
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: cfg.clientId, client_secret: cfg.clientSecret }),
  })
  if (!res.ok) throw await googleError(res, 'token refresh')
  const data = (await res.json()) as { access_token: string; expires_in: number }
  return { accessToken: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 }
}

/** A file or folder in the user's own Google Drive (outside Confluo's app folder). */
export interface DriveItem {
  id: string
  name: string
  mimeType: string
  folder: boolean
  /** Bytes for binary files; null for folders and native Google documents. */
  size: number | null
  modifiedTime: string | null
  /** Native Google documents are converted to this format on import (null = cannot be imported). */
  exportAs: { mime: string; ext: string } | null
  importable: boolean
}

/** What "Pasar desde Google Drive" needs from a Google account, whichever way it is connected. */
export interface DriveSource {
  appFolderId(): Promise<string>
  item(id: string): Promise<DriveItem>
  browse(parent: string, pageToken?: string): Promise<{ items: DriveItem[]; nextPageToken: string | null }>
  children(parent: string): Promise<DriveItem[]>
  read(item: DriveItem): Promise<Readable>
  trash(id: string): Promise<void>
}

const FOLDER_MIME = 'application/vnd.google-apps.folder'
/** Native Google formats and the file type each one is converted to when it is brought into Confluo. */
export const GOOGLE_EXPORTS: Record<string, { mime: string; ext: string }> = {
  'application/vnd.google-apps.document': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: 'docx' },
  'application/vnd.google-apps.spreadsheet': { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' },
  'application/vnd.google-apps.presentation': { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ext: 'pptx' },
  'application/vnd.google-apps.drawing': { mime: 'image/png', ext: 'png' },
  'application/vnd.google-apps.script': { mime: 'application/vnd.google-apps.script+json', ext: 'json' },
}
const ITEM_FIELDS = 'id,name,mimeType,size,modifiedTime,trashed'
export const DRIVE_ID = /^[\w-]{1,200}$/

function toItem(f: any): DriveItem {
  const folder = f.mimeType === FOLDER_MIME
  const native = String(f.mimeType).startsWith('application/vnd.google-apps.')
  const exportAs = native && !folder ? GOOGLE_EXPORTS[f.mimeType] ?? null : null
  return {
    id: f.id, name: String(f.name ?? ''), mimeType: f.mimeType, folder,
    size: !native && f.size !== undefined ? Number(f.size) : null,
    modifiedTime: f.modifiedTime ?? null, exportAs,
    importable: folder || !native || !!exportAs,
  }
}

export class GDriveDriver implements StorageDriver, DriveSource {
  constructor(private secret: GDriveSecret, private save: (s: GDriveSecret) => void) {}

  private async token() {
    if (this.secret.accessToken && (this.secret.expiresAt ?? 0) > Date.now() + 60_000) return this.secret.accessToken
    const t = await exchangeRefreshToken(this.secret.refreshToken)
    this.secret = { ...this.secret, ...t }
    this.save(this.secret)
    return t.accessToken
  }

  private async api(url: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers)
    headers.set('authorization', `Bearer ${await this.token()}`)
    return fetch(url, { ...init, headers })
  }

  private async folder() {
    if (this.secret.folderId) return this.secret.folderId
    const query = `name='${APP_FOLDER}' and mimeType='application/vnd.google-apps.folder' and 'root' in parents and trashed=false`
    const found = await this.api(`${API}/files?q=${encodeURIComponent(query)}&fields=files(id)&pageSize=1`)
    if (!found.ok) throw await googleError(found, 'folder lookup')
    let id = ((await found.json()) as any).files?.[0]?.id as string | undefined
    if (!id) {
      const created = await this.api(`${API}/files?fields=id`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: APP_FOLDER, mimeType: 'application/vnd.google-apps.folder', parents: ['root'] }),
      })
      if (!created.ok) throw await googleError(created, 'folder creation')
      id = ((await created.json()) as any).id as string
    }
    this.secret = { ...this.secret, folderId: id }
    this.save(this.secret)
    return id
  }

  async upload({ stream, name, mime, size }: UploadInput) {
    const parent = await this.folder()
    const headers: Record<string, string> = { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': mime }
    if (size !== null) headers['x-upload-content-length'] = String(size)
    const init = await this.api(`${UPLOAD}?uploadType=resumable&fields=id`, {
      method: 'POST', headers, body: JSON.stringify({ name, parents: [parent], mimeType: mime }),
    })
    if (!init.ok) throw await googleError(init, 'upload session')
    const location = init.headers.get('location')
    if (!location) throw new Error('Google Drive did not return an upload session')

    let offset = 0
    let pending: Buffer[] = []
    let pendingBytes = 0

    const put = async (chunk: Buffer, last: boolean) => {
      const end = offset + chunk.length - 1
      const range = chunk.length === 0 ? `bytes */${offset}` : `bytes ${offset}-${end}/${last ? offset + chunk.length : '*'}`
      for (let attempt = 0; ; attempt++) {
        const res = await fetch(location, { method: 'PUT', headers: { 'content-range': range }, body: new Uint8Array(chunk) as unknown as BodyInit })
        if (res.status === 308 && !last) { offset += chunk.length; return null }
        if (res.ok) { offset += chunk.length; return (await res.json()) as { id: string } }
        if (res.status >= 500 && attempt < 3) { await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt)); continue }
        throw await googleError(res, 'chunk upload')
      }
    }

    for await (const piece of stream) {
      const buf = Buffer.isBuffer(piece) ? piece : Buffer.from(piece)
      pending.push(buf)
      pendingBytes += buf.length
      // Strictly greater: always keep at least one byte back so the final request carries the total size.
      while (pendingBytes > CHUNK) {
        const all = Buffer.concat(pending)
        await put(all.subarray(0, CHUNK), false)
        pending = [all.subarray(CHUNK)]
        pendingBytes = pending[0].length
      }
    }
    const result = await put(Buffer.concat(pending), true)
    if (!result?.id) throw new Error('Google Drive upload did not return a file id')
    return { key: result.id }
  }

  async download(key: string, range?: ByteRange) {
    const res = await this.api(`${API}/files/${encodeURIComponent(key)}?alt=media`, {
      headers: range ? { range: `bytes=${range.start}-${range.end}` } : {},
    })
    if (!res.ok || !res.body) throw await googleError(res, 'download')
    return Readable.fromWeb(res.body as any)
  }

  async remove(key: string) {
    const res = await this.api(`${API}/files/${encodeURIComponent(key)}`, { method: 'DELETE' })
    if (!res.ok && res.status !== 404) throw await googleError(res, 'delete')
  }

  async quota(): Promise<Quota> {
    const res = await this.api(`${API}/about?fields=storageQuota`)
    if (!res.ok) throw await googleError(res, 'quota')
    const q = ((await res.json()) as any).storageQuota ?? {}
    return { total: q.limit ? Number(q.limit) : null, used: Number(q.usage ?? 0) }
  }

  async list(): Promise<RemoteObject[]> {
    const parent = await this.folder()
    const out: RemoteObject[] = []
    let pageToken = ''
    do {
      const query = `'${parent}' in parents and trashed=false and mimeType!='application/vnd.google-apps.folder'`
      const res = await this.api(`${API}/files?q=${encodeURIComponent(query)}&pageSize=1000&fields=nextPageToken,files(id,name,size,mimeType,modifiedTime)${pageToken ? `&pageToken=${pageToken}` : ''}`)
      if (!res.ok) throw await googleError(res, 'list')
      const data = (await res.json()) as any
      for (const f of data.files ?? []) {
        if (out.length >= 100_000) return out // bounded, like every provider listing
        // Native Google Docs have no binary size and cannot be downloaded with alt=media.
        if (String(f.mimeType).startsWith('application/vnd.google-apps')) continue
        out.push({ key: f.id, name: f.name, size: Number(f.size ?? 0), mime: f.mimeType, modified: f.modifiedTime })
      }
      pageToken = data.nextPageToken ?? ''
    } while (pageToken)
    return out
  }

  async test() {
    await this.quota()
    await this.folder()
  }

  /** Confluo's own folder holds encrypted objects: it is hidden from browsing and never imported. */
  appFolderId() {
    return this.folder()
  }

  async item(id: string): Promise<DriveItem & { parents: string[] }> {
    if (!DRIVE_ID.test(id)) throw new Error('Invalid Google Drive id')
    const res = await this.api(`${API}/files/${encodeURIComponent(id)}?fields=${ITEM_FIELDS},parents&supportsAllDrives=true`)
    if (!res.ok) throw await googleError(res, 'file lookup')
    const f = (await res.json()) as any
    if (f.trashed) throw new Error('That item is in the Google Drive trash')
    return { ...toItem(f), parents: f.parents ?? [] }
  }

  /** One page of a folder of the user's Drive ("root", "shared" = shared with me, or a folder id). */
  async browse(parent: string, pageToken = ''): Promise<{ items: DriveItem[]; nextPageToken: string | null }> {
    if (parent !== 'root' && parent !== 'shared' && !DRIVE_ID.test(parent)) throw new Error('Invalid Google Drive id')
    if (pageToken && !/^[\w.~-]{1,500}$/.test(pageToken)) throw new Error('Invalid page token')
    const hidden = await this.folder()
    const q = parent === 'shared' ? 'sharedWithMe=true and trashed=false' : `'${parent}' in parents and trashed=false`
    const url = `${API}/files?q=${encodeURIComponent(q)}&pageSize=200&orderBy=${encodeURIComponent('folder,name_natural')}` +
      `&fields=${encodeURIComponent(`nextPageToken,files(${ITEM_FIELDS})`)}&includeItemsFromAllDrives=true&supportsAllDrives=true` +
      (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '')
    const res = await this.api(url)
    if (!res.ok) throw await googleError(res, 'list')
    const data = (await res.json()) as any
    return {
      items: (data.files ?? []).filter((f: any) => f.id !== hidden && f.mimeType !== 'application/vnd.google-apps.shortcut').map(toItem),
      nextPageToken: data.nextPageToken ?? null,
    }
  }

  /** Every entry of a folder (all pages). */
  async children(parent: string) {
    const out: DriveItem[] = []
    let token = ''
    do {
      const page = await this.browse(parent, token)
      out.push(...page.items)
      token = page.nextPageToken ?? ''
    } while (token)
    return out
  }

  /** The bytes of a Drive file; native Google documents are exported (Google limits exports to 10 MB). */
  async read(item: DriveItem): Promise<Readable> {
    const url = item.exportAs
      ? `${API}/files/${encodeURIComponent(item.id)}/export?mimeType=${encodeURIComponent(item.exportAs.mime)}`
      : `${API}/files/${encodeURIComponent(item.id)}?alt=media&supportsAllDrives=true`
    const res = await this.api(url)
    if (!res.ok || !res.body) throw await googleError(res, item.exportAs ? 'export' : 'download')
    return Readable.fromWeb(res.body as any)
  }

  /** Sends a file to the Google Drive trash (recoverable there for 30 days). */
  async trash(id: string) {
    if (!DRIVE_ID.test(id)) throw new Error('Invalid Google Drive id')
    const res = await this.api(`${API}/files/${encodeURIComponent(id)}?supportsAllDrives=true`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trashed: true }),
    })
    if (!res.ok) throw await googleError(res, 'trash')
  }
}
