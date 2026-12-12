/**
 * Local mode (LOCAL_MODE=1, what the desktop app uses): Confluo opens without signing in.
 *
 * Only this device can reach the server (config.ts refuses local mode with a HOST that other devices can
 * reach), and the person using this computer is its owner: there are no accounts or passwords to manage.
 * Google is only a storage connection, never a way in.
 *
 * Other people who use the same computer, or a web page open in the browser, must not get in just
 * because they can reach 127.0.0.1. So the "confluo" launcher opens the app with a one-time key, read
 * from DATA_DIR/.local-key: only this OS user can read it (the folder is 0700, the file 0600). The key
 * is exchanged for a normal session cookie and a new key is written at once, so a key seen in the
 * browser history no longer works. The cookie keeps the person signed in between visits.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { config } from '../config.js'
import { logActivity, now, one, run, tx } from '../db.js'
import { newId } from './crypto.js'
import { clearSetupCode } from './setup.js'

const keyFile = () => path.join(config.dataDir, '.local-key')
const digest = (v: string) => crypto.createHash('sha256').update(v).digest()
let keyHash: Buffer | null = null
let ownerId: string | null = null

/** Writes a new one-time key for the launcher; the previous one stops working. */
export function rotateLocalKey() {
  const key = crypto.randomBytes(32).toString('base64url')
  const tmp = `${keyFile()}.tmp`
  fs.rmSync(tmp, { force: true })
  fs.writeFileSync(tmp, `${key}\n`, { mode: 0o600, flag: 'wx' })
  fs.renameSync(tmp, keyFile())
  keyHash = digest(key)
}

/** True (once) for the current key, compared in constant time. */
export function useLocalKey(input: unknown): boolean {
  if (!keyHash || typeof input !== 'string' || input.length > 200) return false
  if (!crypto.timingSafeEqual(digest(input.trim()), keyHash)) return false
  rotateLocalKey()
  return true
}

function osUser() {
  try { return os.userInfo().username } catch { return '' }
}

/**
 * The owner: the oldest active administrator. On a fresh install it is created, named after this
 * computer's user. If no account is an active administrator (an installation that was used with
 * accounts before), the oldest account becomes one.
 */
export function localOwnerId(): string {
  if (ownerId && one(`SELECT 1 FROM users WHERE id = ? AND role = 'admin' AND status = 'active'`, [ownerId])) return ownerId
  let created = false
  ownerId = tx(() => {
    const admin = one<{ id: string }>(`SELECT id FROM users WHERE role = 'admin' AND status = 'active' ORDER BY created_at, rowid LIMIT 1`)
    if (admin) return admin.id
    const oldest = one<{ id: string }>('SELECT id FROM users ORDER BY created_at, rowid LIMIT 1')
    if (oldest) {
      run(`UPDATE users SET role = 'admin', status = 'active' WHERE id = ?`, [oldest.id])
      return oldest.id
    }
    const user = osUser()
    const name = user ? user[0].toUpperCase() + user.slice(1) : 'Confluo'
    const handle = user.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60) || 'yo'
    const id = newId()
    run('INSERT INTO users (id, name, email, password_hash, role, status, created_at) VALUES (?,?,?,?,?,?,?)', [id, name, `${handle}@confluo.local`, null, 'admin', 'active', now()])
    created = true
    return id
  })
  if (created) logActivity(ownerId, 'auth.register', 'user', ownerId, { via: 'local' })
  // Nobody has to create the first account any more, so its setup code is no longer needed.
  clearSetupCode()
  return ownerId
}

/*
 * Linux: which OS user owns the other end of a loopback connection, read from /proc/net/tcp(6). The
 * key travels to the browser in the address that "confluo" hands to xdg-open, and process command
 * lines are visible to every user of the computer for a moment. So the key alone could be raced by
 * another user of the same computer: it is only accepted from a connection of this same OS user.
 */

/** "127.0.0.1" or "::1" as the kernel prints it: 32-bit words in host order (little-endian). */
function kernelHex(ip: string): string | null {
  let bytes: number[]
  const v4 = ip.startsWith('::ffff:') && ip.includes('.') ? ip.slice(7) : ip
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) {
    const b = v4.split('.').map(Number)
    if (v4 === ip) return wordsHex(b)
    bytes = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, ...b]
  } else {
    const [head, tail = ''] = ip.split('::')
    const h = head ? head.split(':') : []
    const t = tail ? tail.split(':') : []
    const groups = ip.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h
    if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null
    bytes = groups.flatMap((g) => { const n = parseInt(g, 16); return [n >> 8, n & 0xff] })
  }
  return wordsHex(bytes)
}
function wordsHex(bytes: number[]) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 4) out += bytes.slice(i, i + 4).reverse().map((b) => b.toString(16).padStart(2, '0')).join('')
  return out.toUpperCase()
}

/** The uid of the process at the other end of this connection, or null where it cannot be known. */
export function peerUid(socket: { remoteAddress?: string; remotePort?: number; localAddress?: string; localPort?: number }): number | null {
  if (process.platform !== 'linux' || os.endianness() !== 'LE') return null
  const { remoteAddress, remotePort, localAddress, localPort } = socket
  if (!remoteAddress || !remotePort || !localAddress || !localPort) return null
  const peer = kernelHex(remoteAddress)
  const own = kernelHex(localAddress)
  if (!peer || !own) return null
  const port = (p: number) => p.toString(16).toUpperCase().padStart(4, '0')
  const wantLocal = `${peer}:${port(remotePort)}`
  const wantRemote = `${own}:${port(localPort)}`
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text: string
    try { text = fs.readFileSync(file, 'utf8') } catch { continue }
    for (const line of text.split('\n')) {
      const f = line.trim().split(/\s+/)
      if (f[1] === wantLocal && f[2] === wantRemote && /^\d+$/.test(f[7] ?? '')) return Number(f[7])
    }
  }
  return null
}

/** Who is at the other end: their uid (null where it cannot be known) and whether it is this OS user. */
export function localPeer(socket: Parameters<typeof peerUid>[0]) {
  const uid = peerUid(socket)
  return { uid, same: uid === null || typeof process.getuid !== 'function' || uid === process.getuid() }
}

/** False when the connection provably comes from another user of this computer. */
export function sameOsUser(socket: Parameters<typeof peerUid>[0]) {
  return localPeer(socket).same
}

/** At startup in local mode: make sure the owner exists and write the first key. */
export function initLocalMode() {
  localOwnerId()
  rotateLocalKey()
}
