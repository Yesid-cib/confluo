import crypto from 'node:crypto'
import { promisify } from 'node:util'
import { config } from '../config.js'

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>
/**
 * scrypt with OWASP's recommended cost (N=2^14, r=8, p=5: 16 MiB of memory and five times the work of
 * the p=1 used before version 1.2.1). Hashes record their version; old ones are upgraded on sign-in.
 */
const SCRYPT = { N: 16384, r: 8, p: 5, maxmem: 64 * 1024 * 1024 }
const LEGACY = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const PAD_SALT = crypto.randomBytes(16)

export const newId = () => crypto.randomUUID()
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url')
export const sha256 = (v: string | Buffer) => crypto.createHash('sha256').update(v).digest('hex')

export async function hashPassword(password: string) {
  const salt = crypto.randomBytes(16)
  const key = await scrypt(password, salt, 64, SCRYPT)
  return `scrypt2$${salt.toString('base64')}$${key.toString('base64')}`
}

export async function verifyPassword(password: string, stored: string | null | undefined) {
  if (!stored) return false
  const [algo, saltB64, keyB64] = stored.split('$')
  const params = algo === 'scrypt2' ? SCRYPT : algo === 'scrypt' ? LEGACY : null
  if (!params || !saltB64 || !keyB64) return false
  const expected = Buffer.from(keyB64, 'base64')
  if (expected.length < 16) return false
  const key = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, params)
  // An old hash costs the same total time as a current one, so timing cannot tell them apart.
  if (params === LEGACY) await scrypt(password, PAD_SALT, 64, { ...LEGACY, p: SCRYPT.p - LEGACY.p })
  return crypto.timingSafeEqual(key, expected)
}

/** True for hashes made with older, cheaper parameters (re-hash them when the password is known). */
export const needsRehash = (stored: string | null | undefined) => !!stored && !stored.startsWith('scrypt2$')

const encKey = crypto.createHash('sha256').update(config.encryptionKey).digest()

/** AES-256-GCM, output: v1.<iv>.<tag>.<ciphertext> (base64url) */
export function encrypt(plain: string) {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv)
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.')
}

export function decrypt(payload: string) {
  const [v, iv, tag, data] = payload.split('.')
  if (v !== 'v1') throw new Error('Unsupported ciphertext')
  const decipher = crypto.createDecipheriv('aes-256-gcm', encKey, Buffer.from(iv, 'base64url'))
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8')
}

export const encryptJson = (v: unknown) => encrypt(JSON.stringify(v))
export const decryptJson = <T>(v: string): T => JSON.parse(decrypt(v)) as T

/** Small HMAC-signed tokens: base64url(json).signature */
export function sign(payload: Record<string, unknown>, ttlSeconds: number) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString('base64url')
  const sig = crypto.createHmac('sha256', config.sessionSecret).update(body).digest('base64url')
  return `${body}.${sig}`
}

export function verifySigned<T extends Record<string, unknown>>(token: string | undefined | null): T | null {
  if (!token) return null
  const [body, sig] = token.split('.')
  if (!body || !sig) return null
  const expected = crypto.createHmac('sha256', config.sessionSecret).update(body).digest('base64url')
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (typeof data.exp !== 'number' || data.exp < Date.now() / 1000) return null
    return data as T
  } catch {
    return null
  }
}
