import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { objectKeyFor, type ByteRange, type Quota, type RemoteObject, type StorageDriver, type UploadInput } from './types.js'

export interface LocalSecret {
  path: string
  quotaBytes?: number | null
}

export class LocalDriver implements StorageDriver {
  constructor(private cfg: LocalSecret) {}

  private resolve(key: string) {
    const root = path.resolve(this.cfg.path)
    const full = path.resolve(root, key)
    if (!full.startsWith(root + path.sep)) throw new Error('Invalid object key')
    return full
  }

  async upload({ stream, name }: UploadInput) {
    await fsp.mkdir(this.cfg.path, { recursive: true, mode: 0o700 })
    const key = objectKeyFor(name)
    const target = this.resolve(key)
    try {
      await pipeline(stream, fs.createWriteStream(target, { flags: 'wx', mode: 0o600 }))
    } catch (e) {
      await fsp.rm(target, { force: true })
      throw e
    }
    return { key }
  }

  async download(key: string, range?: ByteRange) {
    const file = this.resolve(key)
    await fsp.access(file)
    return fs.createReadStream(file, range ? { start: range.start, end: range.end } : undefined)
  }

  async remove(key: string) {
    await fsp.rm(this.resolve(key), { force: true })
  }

  async quota(): Promise<Quota> {
    if (this.cfg.quotaBytes) return { total: this.cfg.quotaBytes, used: null }
    await fsp.mkdir(this.cfg.path, { recursive: true })
    const s = await fsp.statfs(this.cfg.path)
    return { total: null, used: null, free: s.bavail * s.bsize }
  }

  async list(): Promise<RemoteObject[]> {
    await fsp.mkdir(this.cfg.path, { recursive: true })
    const out: RemoteObject[] = []
    for (const entry of await fsp.readdir(this.cfg.path, { withFileTypes: true })) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue
      const st = await fsp.stat(path.join(this.cfg.path, entry.name))
      out.push({ key: entry.name, name: entry.name, size: st.size, modified: st.mtime.toISOString() })
    }
    return out
  }

  async test() {
    await fsp.mkdir(this.cfg.path, { recursive: true })
    const probe = path.join(this.cfg.path, `.probe-${Date.now()}`)
    await fsp.writeFile(probe, 'ok')
    await fsp.rm(probe)
  }
}
