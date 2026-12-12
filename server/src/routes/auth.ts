import { Router, type Request, type Response } from 'express'
import { VERSION } from '../version.js'
import { config } from '../config.js'
import { all, logActivity, now, one, run, tx } from '../db.js'
import { assertRecentAuth, createSession, destroySession, markReauth, parseCookies, requireRecentAuth, requireUser, SESSION_COOKIE } from '../lib/auth.js'
import { decrypt, encrypt, hashPassword, needsRehash, newId, randomToken, sha256, sign, verifyPassword, verifySigned } from '../lib/crypto.js'
import { HttpError, badRequest, h, str } from '../lib/http.js'
import { getGoogleConfig, GOOGLE_SCOPES } from '../services/google-config.js'
import { encryptJson } from '../lib/crypto.js'
import { syncQuota } from '../services/accounts.js'
import { RateLimiter, clientKey } from '../lib/limit.js'
import { rcloneAvailable } from '../lib/rclone.js'
import { isOnDevice } from '../lib/hostguard.js'
import { checkSetupCode, clearSetupCode } from '../lib/setup.js'
import { localOwnerId, localPeer, useLocalKey } from '../lib/local.js'
import { assertStrongPassword } from '../lib/passwords.js'
import { newRecoveryCodes, newTotpSecret, otpauthUrl, verifyTotp } from '../lib/totp.js'

export const authRouter = Router()

export const userCount = () => one<{ c: number }>('SELECT COUNT(*) c FROM users')!.c
export const registrationMode = () => (config.localMode ? 'closed' : userCount() === 0 ? 'open' : config.registration)

/** Local mode has no accounts to sign in to or create: Confluo opens straight away (lib/local.ts). */
export const localModeError = () => new HttpError(403, 'LOCAL_MODE', 'Confluo opens without signing in on this computer: open it from the applications menu')

/** Creates a user. The very first account becomes an active admin; in "approval" mode others wait. */
export function createUser(name: string, email: string, passwordHash: string | null) {
  const created = tx(() => {
    if (one('SELECT 1 FROM users WHERE email = ?', [email])) throw new HttpError(409, 'EMAIL_TAKEN', 'An account with that email already exists')
    const id = newId()
    const first = userCount() === 0
    const role = first ? 'admin' : 'user'
    const status = first || config.registration === 'open' ? 'active' : 'pending'
    run('INSERT INTO users (id, name, email, password_hash, role, status, created_at) VALUES (?,?,?,?,?,?,?)', [id, name, email.toLowerCase(), passwordHash, role, status, now()])
    return { id, role, status, first }
  })
  if (created.first) clearSetupCode()
  return created
}

/**
 * Until the first account exists, only this device or someone holding the setup code (server log /
 * DATA_DIR/.setup-code) may create it: otherwise whoever finds a fresh server first becomes its admin.
 */
export const setupPending = () => !config.localMode && userCount() === 0
const setupLimit = new RateLimiter(5, 15 * 60_000)
export function assertSetupAllowed(req: Request, code: unknown) {
  if (!setupPending() || isOnDevice(req)) return
  const key = clientKey(req.ip)
  if (setupLimit.blocked(key)) throw tooMany()
  if (!code) throw new HttpError(403, 'SETUP_CODE_REQUIRED', 'Enter the setup code to create the first account')
  if (!checkSetupCode(code)) {
    setupLimit.hit(key)
    throw new HttpError(403, 'SETUP_CODE_INVALID', 'Wrong setup code')
  }
}

authRouter.get('/me', (req, res) => {
  const mode = registrationMode()
  const setup = setupPending()
  const onDevice = isOnDevice(req)
  const u = req.user && one<{ password_hash: string | null; totp_secret: string | null }>('SELECT password_hash, totp_secret FROM users WHERE id = ?', [req.user.id])
  const linkedGoogle = !!req.user && !!one(`SELECT 1 FROM accounts WHERE user_id = ? AND provider IN ('gdrive','gdrive_rc') LIMIT 1`, [req.user.id])
  res.json({
    // How this person can re-confirm who they are when a sensitive action asks for it.
    user: req.user && u ? { ...req.user, hasPassword: !!u.password_hash, twoFactor: !!u.totp_secret, linkedGoogle } : null,
    server: {
      // Local mode: no sign-in on this computer; the launcher opens the app with a one-time key.
      local: config.localMode,
      registration: mode !== 'closed', registrationMode: mode, setup, setupCodeRequired: setup && !onDevice,
      googleLogin: !!getGoogleConfig(), googleLocal: rcloneAvailable(), onDevice, maxGoogleAccounts: config.maxGoogleAccounts,
      maxUploadBytes: config.maxUploadBytes,
      // The exact version only to signed-in people: it would tell an attacker which fixes are missing.
      ...(req.user ? { version: VERSION } : {}),
    },
  })
})

// Abuse limits: per client (an IPv6 /64 counts as one), independent of the email being tried, plus a
// ceiling per account that no number of addresses can get around.
const registerLimit = new RateLimiter(10, 60 * 60_000)
const loginPerAccount = new RateLimiter(5, 10 * 60_000)
const loginPerIp = new RateLimiter(20, 10 * 60_000)
const loginAccountTotal = new RateLimiter(30, 15 * 60_000)
const mfaLimit = new RateLimiter(5, 10 * 60_000)
export const tooMany = () => new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts, try again in a few minutes')
// Compared against when the email is unknown, so response time does not reveal which accounts exist.
const dummyHash = hashPassword(randomToken(16))

authRouter.post('/register', h(async (req, res) => {
  if (config.localMode) throw localModeError()
  const ip = clientKey(req.ip)
  if (registerLimit.blocked(ip)) throw tooMany()
  registerLimit.hit(ip)
  assertSetupAllowed(req, req.body?.setupCode)
  if (registrationMode() === 'closed') throw new HttpError(403, 'REGISTRATION_CLOSED', 'Registration is disabled on this server')
  const name = str(req.body?.name, 'Name', { max: 120 })
  const email = str(req.body?.email, 'Email', { max: 190 }).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest('Invalid email address', 'VALIDATION')
  const password = str(req.body?.password, 'Password', { max: 200 })
  assertStrongPassword(password, { email, name })
  const { id, status } = createUser(name, email, await hashPassword(password))
  logActivity(id, 'auth.register', 'user', id)
  if (status === 'pending') return res.status(202).json({ ok: true, pending: true })
  createSession(res, req, id)
  res.status(201).json({ ok: true })
}))

/* ---- Second factor: after the password (or Google) succeeds, a short-lived signed ticket ---- */

const MFA_COOKIE = 'confluo_mfa'

/** Starts a session, or asks for the second factor first when the user has 2FA enabled. */
export function beginSession(req: Request, res: Response, user: { id: string; totp_secret: string | null }) {
  if (!user.totp_secret) {
    createSession(res, req, user.id)
    return false
  }
  res.cookie(MFA_COOKIE, sign({ uid: user.id, n: randomToken(8) }, 300), { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, maxAge: 300_000, path: '/api/auth' })
  return true
}

function checkSecondFactor(user: any, code: string): boolean {
  const clean = code.trim().toLowerCase()
  if (/^\d{6}$/.test(clean)) {
    const step = verifyTotp(decrypt(user.totp_secret), clean, user.totp_last_step ?? null)
    if (step === null) return false
    run('UPDATE users SET totp_last_step = ? WHERE id = ?', [step, user.id])
    return true
  }
  // Recovery code: single use.
  const codes: string[] = JSON.parse(user.recovery_codes ?? '[]')
  const i = codes.indexOf(sha256(clean))
  if (i < 0) return false
  codes.splice(i, 1)
  run('UPDATE users SET recovery_codes = ? WHERE id = ?', [JSON.stringify(codes), user.id])
  logActivity(user.id, 'auth.recovery_code_used', 'user', user.id, { left: codes.length })
  return true
}

authRouter.post('/login', h(async (req, res) => {
  if (config.localMode) throw localModeError()
  const email = str(req.body?.email, 'Email', { max: 190 }).toLowerCase()
  const password = str(req.body?.password, 'Password', { max: 200 })
  const ip = clientKey(req.ip)
  const key = `${ip}|${email}`
  if (loginPerAccount.blocked(key) || loginPerIp.blocked(ip) || loginAccountTotal.blocked(email)) throw tooMany()
  const user = one<any>('SELECT * FROM users WHERE email = ?', [email])
  const ok = await verifyPassword(password, user?.password_hash ?? await dummyHash)
  if (!user || !user.password_hash || !ok) {
    loginPerAccount.hit(key)
    loginPerIp.hit(ip)
    // Counted for unknown emails too, so the limit does not reveal which accounts exist.
    loginAccountTotal.hit(email)
    throw new HttpError(401, 'INVALID_CREDENTIALS', 'Wrong email or password')
  }
  loginPerAccount.reset(key)
  if (needsRehash(user.password_hash)) run('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(password), user.id])
  if (user.status === 'pending') throw new HttpError(403, 'ACCOUNT_PENDING', 'An administrator has not approved this account yet')
  if (user.status !== 'active') throw new HttpError(403, 'ACCOUNT_DISABLED', 'This account is disabled')
  if (beginSession(req, res, user)) return res.json({ ok: true, mfa: true })
  logActivity(user.id, 'auth.login', 'user', user.id)
  res.json({ ok: true })
}))

/*
 * Local mode: the launcher opens Confluo with a one-time key that only this computer's user can read
 * (lib/local.ts). Only from a browser on this device, never through a proxy: the key alone is not enough.
 */
const localLimit = new RateLimiter(20, 10 * 60_000)
authRouter.post('/local', h((req, res) => {
  if (!config.localMode) throw new HttpError(404, 'NOT_FOUND', 'Unknown API route')
  // Every attempt comes from 127.0.0.1, so failures count per OS user: another user of this computer
  // cannot lock the owner out by spending the attempts.
  const peer = localPeer(req.socket)
  const bucket = `uid:${peer.uid ?? clientKey(req.ip)}`
  if (localLimit.blocked(bucket)) throw tooMany()
  // A browser on this device, of this same OS user (not another user of the computer who glimpsed the
  // key), and the current one-time key. The key is only spent when everything else is right.
  if (!isOnDevice(req) || !peer.same || !useLocalKey(req.body?.key)) {
    localLimit.hit(bucket)
    throw new HttpError(403, 'LOCAL_KEY_INVALID', 'Open Confluo from the applications menu of this computer')
  }
  const owner = localOwnerId()
  createSession(res, req, owner)
  logActivity(owner, 'auth.login', 'user', owner, { via: 'local' })
  res.json({ ok: true })
}))

authRouter.post('/2fa/verify', h((req, res) => {
  if (config.localMode) throw localModeError()
  const t = verifySigned<{ uid: string }>(parseCookies(req)[MFA_COOKIE])
  if (!t) throw new HttpError(401, 'MFA_EXPIRED', 'Sign in again')
  if (mfaLimit.blocked(t.uid)) throw tooMany()
  const user = one<any>(`SELECT * FROM users WHERE id = ? AND status = 'active'`, [t.uid])
  if (!user?.totp_secret) throw new HttpError(401, 'MFA_EXPIRED', 'Sign in again')
  if (!checkSecondFactor(user, String(req.body?.code ?? ''))) {
    mfaLimit.hit(t.uid)
    throw new HttpError(401, 'INVALID_CODE', 'Wrong code')
  }
  mfaLimit.reset(t.uid)
  res.clearCookie(MFA_COOKIE, { path: '/api/auth' })
  createSession(res, req, user.id)
  logActivity(user.id, 'auth.login', 'user', user.id, { mfa: true })
  res.json({ ok: true })
}))

authRouter.get('/2fa', requireUser, (req, res) => {
  const u = one<any>('SELECT totp_secret, recovery_codes FROM users WHERE id = ?', [req.user!.id])
  res.json({ enabled: !!u.totp_secret, recoveryCodesLeft: u.totp_secret ? JSON.parse(u.recovery_codes ?? '[]').length : 0 })
})

/* ---- Re-confirming who you are before a sensitive action ("sudo mode", see lib/auth.ts) ---- */

const reauthLimit = new RateLimiter(5, 10 * 60_000)

authRouter.post('/reauth', requireUser, h(async (req, res) => {
  const uid = req.user!.id
  if (reauthLimit.blocked(uid)) throw tooMany()
  const u = one<any>('SELECT * FROM users WHERE id = ?', [uid])
  const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, 200) : ''
  const code = typeof req.body?.code === 'string' ? req.body.code.slice(0, 40) : ''
  let ok: boolean
  if (password && u.password_hash) ok = await verifyPassword(password, u.password_hash)
  else if (code && u.totp_secret) ok = checkSecondFactor(u, code)
  else throw badRequest('Enter your password or a verification code', 'VALIDATION')
  if (!ok) {
    reauthLimit.hit(uid)
    throw new HttpError(400, password ? 'INVALID_CREDENTIALS' : 'INVALID_CODE', password ? 'Wrong password' : 'Wrong code')
  }
  reauthLimit.reset(uid)
  if (password && needsRehash(u.password_hash)) run('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(password), uid])
  markReauth(req)
  logActivity(uid, 'auth.reauth', 'user', uid, { with: password ? 'password' : 'code' })
  res.json({ ok: true })
}))

/** Lets the app ask for the re-confirmation before leaving the page (e.g. to Google). */
authRouter.get('/recent', requireUser, requireRecentAuth, (_req, res) => res.json({ ok: true }))

authRouter.post('/2fa/setup', requireUser, requireRecentAuth, h((req, res) => {
  const secret = newTotpSecret()
  run('UPDATE users SET totp_pending = ? WHERE id = ?', [encrypt(secret), req.user!.id])
  res.json({ secret, otpauth: otpauthUrl(secret, req.user!.email) })
}))

authRouter.post('/2fa/enable', requireUser, requireRecentAuth, h((req, res) => {
  if (mfaLimit.blocked(`setup|${req.user!.id}`)) throw tooMany()
  const u = one<any>('SELECT totp_pending, totp_secret FROM users WHERE id = ?', [req.user!.id])
  if (u.totp_secret) throw badRequest('Two-factor authentication is already on')
  if (!u.totp_pending) throw badRequest('Start the setup first')
  const secret = decrypt(u.totp_pending)
  const step = verifyTotp(secret, String(req.body?.code ?? '').trim(), null)
  if (step === null) {
    mfaLimit.hit(`setup|${req.user!.id}`)
    throw new HttpError(400, 'INVALID_CODE', 'Wrong code: check the time on your phone and try again')
  }
  const codes = newRecoveryCodes()
  run('UPDATE users SET totp_secret = ?, totp_pending = NULL, totp_last_step = ?, recovery_codes = ? WHERE id = ?', [
    encrypt(secret), step, JSON.stringify(codes.map((c) => sha256(c))), req.user!.id,
  ])
  // Every other device has to sign in again, now with the second factor.
  const current = sha256(parseCookies(req)[SESSION_COOKIE] ?? '')
  run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', [req.user!.id, current])
  logActivity(req.user!.id, 'auth.2fa_enabled', 'user', req.user!.id)
  res.json({ ok: true, recoveryCodes: codes })
}))

authRouter.post('/2fa/disable', requireUser, h((req, res) => {
  if (mfaLimit.blocked(req.user!.id)) throw tooMany()
  const u = one<any>('SELECT * FROM users WHERE id = ?', [req.user!.id])
  if (!u.totp_secret) return res.json({ ok: true })
  if (!checkSecondFactor(u, String(req.body?.code ?? ''))) {
    mfaLimit.hit(req.user!.id)
    throw new HttpError(400, 'INVALID_CODE', 'Wrong code')
  }
  run('UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last_step = NULL, recovery_codes = NULL WHERE id = ?', [req.user!.id])
  logActivity(req.user!.id, 'auth.2fa_disabled', 'user', req.user!.id)
  res.json({ ok: true })
}))

authRouter.post('/logout', requireUser, (req, res) => {
  destroySession(req, res)
  res.json({ ok: true })
})

authRouter.patch('/profile', requireUser, h((req, res) => {
  const name = str(req.body?.name, 'Name', { max: 120 })
  run('UPDATE users SET name = ? WHERE id = ?', [name, req.user!.id])
  res.json({ ok: true })
}))

authRouter.post('/password', requireUser, h(async (req, res) => {
  if (loginPerAccount.blocked(`pw|${req.user!.id}`)) throw tooMany()
  const user = one<any>('SELECT password_hash FROM users WHERE id = ?', [req.user!.id])
  // Without a current password to check (Google-only accounts), adding one needs a recent sign-in:
  // otherwise a borrowed session could plant a password and keep the account forever.
  if (!user.password_hash) assertRecentAuth(req)
  if (user.password_hash && !(await verifyPassword(String(req.body?.current ?? ''), user.password_hash))) {
    loginPerAccount.hit(`pw|${req.user!.id}`)
    throw new HttpError(400, 'INVALID_CREDENTIALS', 'Current password is wrong')
  }
  const next = str(req.body?.next, 'New password', { max: 200 })
  assertStrongPassword(next, { email: req.user!.email, name: req.user!.name })
  run('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(next), req.user!.id])
  // Sign out every other device.
  const current = sha256(parseCookies(req)[SESSION_COOKIE] ?? '')
  run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', [req.user!.id, current])
  logActivity(req.user!.id, 'auth.password_changed', 'user', req.user!.id)
  res.json({ ok: true })
}))

authRouter.get('/sessions', requireUser, (req, res) => {
  const current = sha256(parseCookies(req)[SESSION_COOKIE] ?? '')
  res.json(all<any>('SELECT id, user_agent, ip, created_at, last_seen_at, token_hash FROM sessions WHERE user_id = ? ORDER BY last_seen_at DESC', [req.user!.id])
    .map(({ token_hash, ...s }) => ({ ...s, current: token_hash === current })))
})

authRouter.delete('/sessions/:id', requireUser, (req, res) => {
  run('DELETE FROM sessions WHERE id = ? AND user_id = ?', [req.params.id, req.user!.id])
  res.json({ ok: true })
})

/* ---------------- Google OAuth (sign-in and Drive connection) ---------------- */

export const oauthRouter = Router()
const OAUTH_COOKIE = 'confluo_oauth'

const oauthStartLimit = new RateLimiter(30, 10 * 60_000)

oauthRouter.get('/google/start', h((req, res) => {
  const ip = clientKey(req.ip)
  if (oauthStartLimit.blocked(ip)) throw tooMany()
  oauthStartLimit.hit(ip)
  let flow = req.query.flow === 'connect' ? 'connect' : 'login'
  // Local mode: Google only connects storage; it is never a way in.
  if (flow === 'login' && config.localMode) throw localModeError()
  const cfg = getGoogleConfig()
  if (!cfg) throw new HttpError(400, 'GOOGLE_NOT_CONFIGURED', 'An administrator must add Google OAuth credentials in Settings first')
  if (flow === 'connect' && !req.user) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in required')
  // A linked Google account also signs in to this Confluo account: linking one is a sensitive action.
  if (flow === 'connect') {
    try { assertRecentAuth(req) } catch { return res.redirect('/storage?error=reauth') }
  }
  // On a fresh server, signing in with Google creates the administrator: same rule as registering.
  if (flow === 'login' && setupPending()) {
    try {
      assertSetupAllowed(req, req.query.setup)
    } catch (e) {
      return res.redirect(`/register?${new URLSearchParams({ error: e instanceof HttpError && e.status === 429 ? 'too_many' : 'setup_code' })}`)
    }
    flow = 'setup'
  }
  const state = randomToken(24)
  run('DELETE FROM oauth_states WHERE expires_at < ?', [now()])
  run('INSERT INTO oauth_states (state_hash, user_id, flow, expires_at) VALUES (?,?,?,?)', [sha256(state), req.user?.id ?? null, flow, new Date(Date.now() + 10 * 60_000).toISOString()])
  // Bind the state to this browser: a callback URL started by someone else is rejected (login CSRF).
  res.cookie(OAUTH_COOKIE, state, { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, maxAge: 10 * 60_000, path: '/api/oauth' })
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  url.search = new URLSearchParams({
    client_id: cfg.clientId, redirect_uri: cfg.redirectUri, response_type: 'code', scope: GOOGLE_SCOPES.join(' '),
    access_type: 'offline', prompt: 'consent select_account', include_granted_scopes: 'true', state,
  }).toString()
  res.redirect(url.toString())
}))

oauthRouter.get('/google/callback', h(async (req, res) => {
  const back = (path: string, params: Record<string, string>) => res.redirect(`${path}?${new URLSearchParams(params)}`)
  const state = String(req.query.state ?? '')
  const bound = parseCookies(req)[OAUTH_COOKIE]
  res.clearCookie(OAUTH_COOKIE, { path: '/api/oauth' })
  if (!state || bound !== state) return back('/login', { error: 'oauth_state' })
  const row = one<any>('SELECT * FROM oauth_states WHERE state_hash = ?', [sha256(state)])
  run('DELETE FROM oauth_states WHERE state_hash = ?', [sha256(state)])
  if (!row || Date.parse(row.expires_at) < Date.now()) return back('/login', { error: 'oauth_state' })
  // A "connect" flow must finish in the same signed-in account that started it.
  if (row.flow === 'connect' && req.user?.id !== row.user_id) return back('/login', { error: 'oauth_state' })
  // Only a sign-in started with the setup code (or on this device) may create the very first account.
  if (row.flow === 'login' && setupPending()) return back('/register', { error: 'setup_code' })
  if (row.flow === 'setup') row.flow = 'login'
  const failPath = row.flow === 'connect' ? '/storage' : '/login'
  if (req.query.error) return back(failPath, { error: String(req.query.error) })
  const cfg = getGoogleConfig()
  if (!cfg) return back(failPath, { error: 'google_not_configured' })

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: String(req.query.code ?? ''), client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: cfg.redirectUri, grant_type: 'authorization_code' }),
  })
  if (!tokenRes.ok) return back(failPath, { error: 'token_exchange' })
  const tokens = (await tokenRes.json()) as { access_token: string; refresh_token?: string; expires_in: number; scope?: string }
  const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${tokens.access_token}` } })
  if (!infoRes.ok) return back(failPath, { error: 'userinfo' })
  const info = (await infoRes.json()) as { sub: string; email: string; email_verified?: boolean; name?: string }
  // Only trust addresses Google has verified; otherwise anyone could claim another user's email.
  if (!info.email || info.email_verified !== true) return back(failPath, { error: 'email_unverified' })
  const hasDrive = (tokens.scope ?? '').includes('auth/drive')

  let userId: string = row.user_id
  let needMfa = false
  // A Google identity belongs to at most one Confluo user: the one that linked it first.
  const linkedTo = one<{ user_id: string }>(`SELECT user_id FROM accounts WHERE provider = 'gdrive' AND external_id = ? ORDER BY created_at LIMIT 1`, [info.sub])
  if (row.flow === 'connect' && linkedTo && linkedTo.user_id !== row.user_id) return back('/storage', { error: 'google_in_use' })
  if (row.flow === 'login') {
    // Any Google account the user linked as storage also signs them in (it is "their" Google).
    const existing = linkedTo
      ? one<any>('SELECT * FROM users WHERE id = ?', [linkedTo.user_id])
      : one<any>('SELECT * FROM users WHERE email = ?', [info.email.toLowerCase()])
    let user = existing
    if (existing && !linkedTo) {
      // Without email verification, a password account with this address may have been created by
      // someone else beforehand (with API keys, storage or shares of their own). Only merge when the
      // account has no password or this same Google identity was linked to it before.
      const linked = one(`SELECT 1 FROM accounts WHERE user_id = ? AND provider = 'gdrive' AND external_id = ?`, [existing.id, info.sub])
      if (existing.password_hash && !linked) return back('/login', { error: 'account_exists' })
    } else {
      if (registrationMode() === 'closed') return back('/login', { error: 'registration_closed' })
      const created = createUser(info.name || info.email, info.email, null)
      logActivity(created.id, 'auth.register', 'user', created.id, { via: 'google' })
      user = one<any>('SELECT * FROM users WHERE id = ?', [created.id])
    }
    if (user.status === 'pending') return back('/login', { error: 'pending' })
    if (user.status !== 'active') return back('/login', { error: 'disabled' })
    userId = user.id
    needMfa = beginSession(req, res, user)
  }

  // Connect (or refresh) the Drive account when we got a refresh token with Drive scope.
  const existingAcc = one<any>(`SELECT id FROM accounts WHERE user_id = ? AND provider = 'gdrive' AND external_id = ?`, [userId, info.sub])
  const googleCount = one<{ n: number }>(`SELECT COUNT(*) n FROM accounts WHERE user_id = ? AND provider IN ('gdrive','gdrive_rc')`, [userId])!.n
  const atLimit = !existingAcc && googleCount >= config.maxGoogleAccounts
  if (atLimit && row.flow === 'connect') return back('/storage', { error: 'google_limit' })
  if (hasDrive && tokens.refresh_token && !atLimit) {
    const secret = encryptJson({ refreshToken: tokens.refresh_token, accessToken: tokens.access_token, expiresAt: Date.now() + tokens.expires_in * 1000, email: info.email })
    let accId = existingAcc?.id as string | undefined
    if (accId) run(`UPDATE accounts SET secret = ?, status = 'connected', last_error = NULL WHERE id = ?`, [secret, accId])
    else {
      accId = newId()
      run('INSERT INTO accounts (id, user_id, provider, label, external_id, secret, created_at) VALUES (?,?,?,?,?,?,?)', [accId, userId, 'gdrive', info.email, info.sub, secret, now()])
      logActivity(userId, 'account.connect', 'account', accId, { provider: 'gdrive', label: info.email })
    }
    const acc = one<any>('SELECT * FROM accounts WHERE id = ?', [accId])
    await syncQuota(acc)
  } else if (row.flow === 'connect' && !existingAcc) {
    return back('/storage', { error: 'drive_scope_missing' })
  }
  if (needMfa) return res.redirect('/login?mfa=1')
  return res.redirect(row.flow === 'connect' ? '/storage?connected=gdrive' : atLimit ? '/?notice=google_limit' : '/')
}))
