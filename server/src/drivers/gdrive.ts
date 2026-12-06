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

export class GDriveDriver implements StorageDriver {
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
}
