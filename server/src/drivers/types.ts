import type { Readable } from 'node:stream'

export type ProviderId = 'local' | 's3' | 'webdav' | 'gdrive' | 'gdrive_rc'

/** Both ways of connecting a Google account (own OAuth app, or rclone on this device). */
export const GOOGLE_PROVIDERS = ['gdrive', 'gdrive_rc'] as const

export interface UploadInput {
  stream: Readable
  name: string
  mime: string
  /** Declared size when known up front (used by some providers for resumable sessions). */
  size: number | null
}

export interface Quota {
  /** Total capacity in bytes; null = unlimited/unknown. */
  total: number | null
  /** Bytes used as reported by the provider; null = compute from our own index. */
  used: number | null
  /** Free space reported by the underlying medium (e.g. a disk) when there is no explicit quota. */
  free?: number
}

export interface RemoteObject {
  key: string
  name: string
  size: number
  mime?: string
  modified?: string
}

export interface ByteRange {
  start: number
  end: number
}

export interface StorageDriver {
  upload(input: UploadInput): Promise<{ key: string }>
  download(key: string, range?: ByteRange): Promise<Readable>
  remove(key: string): Promise<void>
  quota(): Promise<Quota>
  /** Objects present in the app folder/prefix, used by "Sync" to import files added outside the app. */
  list(): Promise<RemoteObject[]>
  /** Throws a readable error when the credentials or location are not usable. */
  test(): Promise<void>
}

export function objectKeyFor(name: string) {
  const safe = name.replace(/[^\w.\- ()\[\]]+/g, '_').slice(-120) || 'file'
  return `${crypto.randomUUID()}-${safe}`
}

/** Removes the "<uuid>-" prefix we add to object keys. */
export function displayNameFromKey(key: string) {
  const base = key.split('/').pop() || key
  return base.replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/, '')
}
