/**
 * "Entrar con Google" / "Conectar Google Drive" without a Google Cloud project, through rclone.
 * Google sends its answer to rclone on 127.0.0.1 of this device, so these flows are only offered to
 * browsers on the server itself (the desktop app). That also means nobody on the network can start a
 * sign-in and trick someone else into approving it.
 */
import crypto from 'node:crypto'
import { Router, type Request } from 'express'
import { config } from '../config.js'
import { logActivity, now, one, run } from '../db.js'
import { assertRecentAuth, markReauth, parseCookies } from '../lib/auth.js'
import { encryptJson, newId, randomToken, sha256 } from '../lib/crypto.js'
import { HttpError, h } from '../lib/http.js'
import { RateLimiter, clientKey } from '../lib/limit.js'
import { isOnDevice } from '../lib/hostguard.js'
import { cancelAuthorize, getAuthorize, rcloneAvailable, startAuthorize, takeToken } from '../lib/rclone.js'
import { googleIdentity } from '../drivers/rdrive.js'
import { GOOGLE_PROVIDERS } from '../drivers/types.js'
import { syncQuota } from '../services/accounts.js'
import type { AccountRow } from '../drivers/index.js'
import { beginSession, createUser, localModeError, registrationMode, tooMany } from './auth.js'

export const googleLocalRouter = Router()

const COOKIE = 'confluo_glocal'
const limiter = new RateLimiter(20, 10 * 60_000)
interface Pending { flow: 'login' | 'connect' | 'reauth'; userId: string | null; binding: string; expires: number }
const pending = new Map<string, Pending>()

/** True when the request comes from a browser on this same device (and not through a proxy from elsewhere). */
export const isLoopback = isOnDevice

export const googleCount = (userId: string) =>
  one<{ n: number }>(`SELECT COUNT(*) n FROM accounts WHERE user_id = ? AND provider IN (${GOOGLE_PROVIDERS.map(() => '?').join(',')})`, [userId, ...GOOGLE_PROVIDERS])!.n

googleLocalRouter.post('/start', h(async (req, res) => {
  if (!isLoopback(req)) throw new HttpError(403, 'GOOGLE_LOCAL_ONLY', 'Google sign-in without Google Cloud only works on the device that runs Confluo')
  if (limiter.blocked(clientKey(req.ip))) throw tooMany()
  limiter.hit(clientKey(req.ip))
  const flow = req.body?.flow === 'connect' ? 'connect' : req.body?.flow === 'reauth' ? 'reauth' : 'login'
  // Local mode: Google only connects storage; it is never a way in.
  if (flow === 'login' && config.localMode) throw localModeError()
  if (!rcloneAvailable()) throw new HttpError(400, 'RCLONE_MISSING', 'Install rclone on this device first (https://rclone.org/install/)')
  if (flow !== 'login' && !req.user) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in required')
  if (flow === 'connect') {
    // A linked Google account also signs in to this Confluo account: linking one is a sensitive action.
    assertRecentAuth(req)
    if (googleCount(req.user!.id) >= config.maxGoogleAccounts) throw new HttpError(400, 'GOOGLE_LIMIT', `You can link up to ${config.maxGoogleAccounts} Google accounts`)
  }
  for (const [id, p] of pending) if (p.expires < Date.now()) pending.delete(id)
  const id = randomToken(18)
  const binding = randomToken(24)
  let started
  try {
    started = await startAuthorize(id)
  } catch (e) {
    throw new HttpError(409, 'GOOGLE_BUSY', e instanceof Error ? e.message : String(e))
  }
  if (started.status === 'error' || !started.url) throw new HttpError(502, 'RCLONE_ERROR', started.error ?? 'rclone did not start the Google sign-in')
  pending.set(id, { flow, userId: req.user?.id ?? null, binding: sha256(binding), expires: Date.now() + 10 * 60_000 })
  res.cookie(COOKIE, binding, { httpOnly: true, sameSite: 'strict', secure: config.secureCookies, maxAge: 10 * 60_000, path: '/api/google-local' })
  res.json({ id, url: started.url })
}))

function own(req: Request, id: string) {
  const p = pending.get(id)
  const b = parseCookies(req)[COOKIE]
  const same = !!p && !!b && crypto.timingSafeEqual(Buffer.from(sha256(b)), Buffer.from(p.binding))
  if (!p || !same || p.expires < Date.now()) throw new HttpError(404, 'NOT_FOUND', 'Sign-in not found or expired')
  if (p.flow !== 'login' && req.user?.id !== p.userId) throw new HttpError(404, 'NOT_FOUND', 'Sign-in not found or expired')
  return p
}

googleLocalRouter.post('/:id/cancel', (req, res) => {
  own(req, String(req.params.id))
  cancelAuthorize(String(req.params.id))
  pending.delete(String(req.params.id))
  res.json({ ok: true })
})

googleLocalRouter.get('/:id', h(async (req, res) => {
  const id = String(req.params.id)
  const p = own(req, id)
  const flow = getAuthorize(id)
  if (!flow) { pending.delete(id); return res.json({ status: 'error', error: 'expired' }) }
  if (flow.status === 'starting' || flow.status === 'waiting') return res.json({ status: 'waiting' })
  if (flow.status !== 'done') { pending.delete(id); cancelAuthorize(id); return res.json({ status: 'error', error: flow.error ?? flow.status }) }
  const token = takeToken(id)!
  pending.delete(id)
  res.clearCookie(COOKIE, { path: '/api/google-local' })

  let who
  try { who = await googleIdentity(token) } catch { return res.json({ status: 'error', error: 'userinfo' }) }
  const externalId = `perm:${who.permissionId}`
  const linkedTo = one<{ user_id: string }>(`SELECT user_id FROM accounts WHERE provider = 'gdrive_rc' AND external_id = ? ORDER BY created_at LIMIT 1`, [externalId])

  // Re-confirming who you are: the Google account must be one this person signs in with.
  if (p.flow === 'reauth') {
    const me = one<{ email: string; password_hash: string | null }>('SELECT email, password_hash FROM users WHERE id = ?', [p.userId])
    const mine = linkedTo?.user_id === p.userId || (!linkedTo && !!me && !me.password_hash && me.email.toLowerCase() === who.email)
    if (!mine) return res.json({ status: 'error', error: 'reauth_other_account' })
    markReauth(req)
    logActivity(p.userId, 'auth.reauth', 'user', p.userId, { with: 'google' })
    return res.json({ status: 'done', reauth: true, email: who.email })
  }

  let userId = p.userId
  let mfa = false
  if (p.flow === 'connect') {
    if (linkedTo && linkedTo.user_id !== userId) return res.json({ status: 'error', error: 'google_in_use' })
  } else {
    let user = linkedTo ? one<any>('SELECT * FROM users WHERE id = ?', [linkedTo.user_id]) : one<any>('SELECT * FROM users WHERE email = ?', [who.email])
    // Same rule as with Google OAuth: never merge into a password account that never linked this Google.
    if (user && !linkedTo && user.password_hash) return res.json({ status: 'error', error: 'account_exists' })
    if (!user) {
      if (registrationMode() === 'closed') return res.json({ status: 'error', error: 'registration_closed' })
      const created = createUser(who.name, who.email, null)
      logActivity(created.id, 'auth.register', 'user', created.id, { via: 'google-local' })
      user = one<any>('SELECT * FROM users WHERE id = ?', [created.id])
    }
    if (user.status === 'pending') return res.json({ status: 'error', error: 'pending' })
    if (user.status !== 'active') return res.json({ status: 'error', error: 'disabled' })
    userId = user.id
    mfa = beginSession(req, res, user)
  }

  // Link (or refresh) the Drive of this Google account to the user's shared storage.
  const existing = one<AccountRow>(`SELECT * FROM accounts WHERE user_id = ? AND provider = 'gdrive_rc' AND external_id = ?`, [userId, externalId])
  const secret = encryptJson({ token, email: who.email, permissionId: who.permissionId })
  let limited = false
  let accountId: string | null = existing?.id ?? null
  if (existing) {
    run(`UPDATE accounts SET secret = ?, status = 'connected', last_error = NULL WHERE id = ?`, [secret, existing.id])
  } else if (googleCount(userId!) >= config.maxGoogleAccounts) {
    limited = true
  } else {
    accountId = newId()
    run('INSERT INTO accounts (id, user_id, provider, label, external_id, secret, created_at) VALUES (?,?,?,?,?,?,?)', [accountId, userId, 'gdrive_rc', who.email, externalId, secret, now()])
    logActivity(userId, 'account.connect', 'account', accountId, { provider: 'gdrive_rc', label: who.email })
  }
  if (accountId) await syncQuota(one<AccountRow>('SELECT * FROM accounts WHERE id = ?', [accountId])!)
  res.json({ status: 'done', mfa, email: who.email, accountId, limited })
}))
