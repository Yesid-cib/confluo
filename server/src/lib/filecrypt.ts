import crypto from 'node:crypto'
import { Transform, type Readable } from 'node:stream'
import { decrypt, encrypt } from './crypto.js'

/**
 * File content encryption (AES-256-GCM in independent 64 KiB records).
 *
 * Each file gets its own random data key, stored in the database wrapped with the server's master key.
 * Every record is   nonce (12) | ciphertext | tag (16)   and authenticates its index and whether it is
 * the last one, so records cannot be altered, reordered, dropped or truncated without detection.
 * Records are independent, which keeps byte-range requests (video seeking) cheap.
 */
export const CHUNK = 64 * 1024
export const OVERHEAD = 12 + 16
const RECORD = CHUNK + OVERHEAD

export const recordCount = (size: number) => Math.max(1, Math.ceil(size / CHUNK))
/** Stored (encrypted) size of a plaintext of `size` bytes. */
export const encryptedSize = (size: number) => size + recordCount(size) * OVERHEAD

export function newFileKey() {
  const key = crypto.randomBytes(32)
  return { key, wrapped: encrypt(key.toString('base64')) }
}
export const unwrapFileKey = (wrapped: string) => Buffer.from(decrypt(wrapped), 'base64')

function aad(index: number, last: boolean) {
  const b = Buffer.alloc(9)
  b.writeBigUInt64BE(BigInt(index))
  b[8] = last ? 1 : 0
  return b
}

function seal(key: Buffer, index: number, last: boolean, plain: Buffer) {
  const nonce = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce)
  c.setAAD(aad(index, last))
  return Buffer.concat([nonce, c.update(plain), c.final(), c.getAuthTag()])
}

function open(key: Buffer, index: number, last: boolean, record: Buffer) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, record.subarray(0, 12))
  d.setAAD(aad(index, last))
  d.setAuthTag(record.subarray(record.length - 16))
  return Buffer.concat([d.update(record.subarray(12, record.length - 16)), d.final()])
}

/** Plaintext in, encrypted records out. The last record is held back until the end is known. */
export function encryptStream(key: Buffer) {
  let buf: Buffer = Buffer.alloc(0)
  let index = 0
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
      // Keep at least one full chunk buffered: it might turn out to be the last one.
      while (buf.length > CHUNK) {
        this.push(seal(key, index++, false, buf.subarray(0, CHUNK)))
        buf = buf.subarray(CHUNK)
      }
      cb()
    },
    flush(cb) {
      this.push(seal(key, index++, true, buf))
      cb()
    },
  })
}

/** Byte range of the stored object holding plaintext bytes [start, end]. */
export function encryptedRange(size: number, start: number, end: number) {
  const first = Math.floor(start / CHUNK)
  const last = Math.floor(end / CHUNK)
  return { first, start: first * RECORD, end: Math.min((last + 1) * RECORD, encryptedSize(size)) - 1 }
}

/**
 * Encrypted records in (starting at record `first`), plaintext bytes [start, end] out.
 * Fails the stream on any tampering, truncation or trailing data.
 */
export function decryptStream(key: Buffer, size: number, first: number, start: number, end: number) {
  const total = recordCount(size)
  const lastIndex = size === 0 ? 0 : Math.floor(end / CHUNK)
  let index = first
  let skip = start - first * CHUNK
  let left = Math.max(0, end - start + 1)
  let buf: Buffer = Buffer.alloc(0)
  const recordLen = (i: number) => (i === total - 1 ? size - i * CHUNK : CHUNK) + OVERHEAD
  const emit = (t: Transform) => {
    while (index <= lastIndex && buf.length >= recordLen(index)) {
      const len = recordLen(index)
      let plain = open(key, index, index === total - 1, buf.subarray(0, len))
      buf = buf.subarray(len)
      index++
      if (skip) { plain = plain.subarray(skip); skip = 0 }
      if (plain.length > left) plain = plain.subarray(0, left)
      left -= plain.length
      if (plain.length) t.push(plain)
    }
  }
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
      try { emit(this) } catch { return cb(new Error('Encrypted content failed its integrity check')) }
      if (index > lastIndex && buf.length) return cb(new Error('Unexpected data after the encrypted content'))
      cb()
    },
    flush(cb) {
      try { emit(this) } catch { return cb(new Error('Encrypted content failed its integrity check')) }
      cb(left > 0 || buf.length ? new Error('Encrypted content is truncated') : null)
    },
  })
}

export type PlainSource = (range?: { start: number; end: number }) => Promise<Readable>
