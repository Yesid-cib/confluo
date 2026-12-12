import { PassThrough, Readable } from 'node:stream'
import { Agent, fetch as undiciFetch } from 'undici'
import { guardedLookup } from '../lib/netguard.js'
import { objectKeyFor, type ByteRange, type Quota, type RemoteObject, type StorageDriver, type UploadInput } from './types.js'

export interface WebDavSecret {
  url: string
  username: string
  password: string
  basePath?: string
  quotaBytes?: number | null
  /** Refuse connections to internal addresses (accounts added by non-administrators). */
  guard?: boolean
}

const decodeXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

/**
 * Text of the first <name> element. The WebDAV server is untrusted: this scans the text once (no
 * backtracking regex), so a crafted answer cannot freeze the server.
 */
export function tag(xml: string, name: string) {
  const open = new RegExp(`<(?:[\\w-]+:)?${name}(?=[\\s/>])`, 'i').exec(xml)
  if (!open) return undefined
  const end = xml.indexOf('>', open.index + open[0].length)
  if (end < 0 || xml[end - 1] === '/') return undefined
  const close = new RegExp(`</(?:[\\w-]+:)?${name}\\s*>`, 'ig')
  close.lastIndex = end + 1
  const m = close.exec(xml)
  return m ? decodeXml(xml.slice(end + 1, m.index).trim()) : undefined
}

/** Answers bigger than this are refused (a listing of 100 000 files is a few MB). */
const MAX_XML = 32 * 1024 * 1024
export const MAX_LISTED = 100_000

async function readText(res: Response, max = MAX_XML) {
  if (!res.body) return ''
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
    size += chunk.length
    if (size > max) throw new Error('The WebDAV server answered with too much data')
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

const guardedAgent = new Agent({ connect: { lookup: guardedLookup as any } })

export class WebDavDriver implements StorageDriver {
  private base: string
  constructor(private cfg: WebDavSecret) {
    const root = cfg.url.replace(/\/+$/, '')
    const sub = (cfg.basePath ?? 'Confluo').replace(/^\/+|\/+$/g, '')
    this.base = sub ? `${root}/${sub.split('/').map(encodeURIComponent).join('/')}` : root
  }

  /** Never follows redirects (they could bounce requests, with credentials, to internal hosts). */
  private dav(url: string, init: RequestInit = {}): Promise<Response> {
    if (!this.cfg.guard) return fetch(url, { ...init, redirect: 'manual' })
    return undiciFetch(url, { ...(init as any), redirect: 'manual', dispatcher: guardedAgent }) as unknown as Promise<Response>
  }

  private headers(extra: Record<string, string> = {}) {
    return { authorization: `Basic ${Buffer.from(`${this.cfg.username}:${this.cfg.password}`).toString('base64')}`, ...extra }
  }
  private url(key: string) {
    return `${this.base}/${encodeURIComponent(key)}`
  }
  private async ensureBase() {
    const res = await this.dav(`${this.base}/`, { method: 'MKCOL', headers: this.headers() })
    if (!res.ok && res.status !== 405 && res.status !== 301) throw new Error(`WebDAV MKCOL failed (${res.status})`)
  }

  async upload({ stream, name, mime, size }: UploadInput) {
    await this.ensureBase()
    const key = objectKeyFor(name)
    const headers: Record<string, string> = this.headers({ 'content-type': mime })
    if (size !== null) headers['content-length'] = String(size)
    const res = await this.dav(this.url(key), { method: 'PUT', headers, body: Readable.toWeb(stream) as any, duplex: 'half' } as RequestInit)
    if (!res.ok) throw new Error(`WebDAV upload failed (${res.status})`)
    return { key }
  }

  async download(key: string, range?: ByteRange) {
    const res = await this.dav(this.url(key), { headers: this.headers(range ? { range: `bytes=${range.start}-${range.end}` } : {}) })
    if (!res.ok || !res.body) throw new Error(`WebDAV download failed (${res.status})`)
    const body = Readable.fromWeb(res.body as any)
    // Some servers ignore Range and answer 200 with the whole object: cut the requested slice ourselves.
    return range && res.status === 200 ? slice(body, range.start, range.end) : body
  }

  async remove(key: string) {
    const res = await this.dav(this.url(key), { method: 'DELETE', headers: this.headers() })
    if (!res.ok && res.status !== 404) throw new Error(`WebDAV delete failed (${res.status})`)
  }

  private async propfind(url: string, depth: '0' | '1', props: string) {
    const res = await this.dav(url, {
      method: 'PROPFIND',
      headers: this.headers({ depth, 'content-type': 'application/xml' }),
      body: `<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop>${props}</d:prop></d:propfind>`,
    })
    if (res.status !== 207) throw new Error(`WebDAV PROPFIND failed (${res.status})`)
    return readText(res)
  }

  async quota(): Promise<Quota> {
    if (this.cfg.quotaBytes) return { total: this.cfg.quotaBytes, used: null }
    try {
      const xml = await this.propfind(`${this.cfg.url.replace(/\/+$/, '')}/`, '0', '<d:quota-available-bytes/><d:quota-used-bytes/>')
      const avail = Number(tag(xml, 'quota-available-bytes'))
      const used = Number(tag(xml, 'quota-used-bytes'))
      if (Number.isFinite(avail) && avail >= 0 && Number.isFinite(used)) return { total: avail + used, used }
    } catch { /* server without quota support */ }
    return { total: null, used: null }
  }

  async list(): Promise<RemoteObject[]> {
    await this.ensureBase()
    const xml = await this.propfind(`${this.base}/`, '1', '<d:getcontentlength/><d:getcontenttype/><d:getlastmodified/><d:resourcetype/>')
    const out: RemoteObject[] = []
    for (const resp of xml.split(/<(?:[\w-]+:)?response[\s>]/i).slice(1)) {
      if (out.length >= MAX_LISTED) break
      const href = tag(resp, 'href')
      if (!href || /<(?:[\w-]+:)?collection\s*\/?>/i.test(resp)) continue
      const key = decodeURIComponent(href.replace(/\/+$/, '').split('/').pop() || '')
      if (!key) continue
      const modified = tag(resp, 'getlastmodified')
      out.push({ key, name: key, size: Number(tag(resp, 'getcontentlength') ?? 0), mime: tag(resp, 'getcontenttype'), modified: modified ? new Date(modified).toISOString() : undefined })
    }
    return out
  }

  async test() {
    await this.ensureBase()
    await this.propfind(`${this.base}/`, '0', '<d:resourcetype/>')
  }
}

function slice(src: Readable, start: number, end: number): Readable {
  let pos = 0
  const out = new PassThrough()
  src.on('data', (chunk: Buffer) => {
    const from = Math.max(0, start - pos)
    const to = Math.min(chunk.length, end - pos + 1)
    pos += chunk.length
    if (to > from && !out.write(chunk.subarray(from, to))) src.pause()
    if (pos > end) { src.destroy(); out.end() }
  })
  out.on('drain', () => src.resume())
  src.on('end', () => out.end())
  src.on('error', (e) => out.destroy(e))
  return out
}
