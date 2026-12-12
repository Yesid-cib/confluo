import type { NextFunction, Request, Response } from 'express'
import { config } from '../config.js'
import { now, one, run } from '../db.js'
import { HttpError, forbidden } from './http.js'
import { newId, randomToken, sha256 } from './crypto.js'
import { localOwnerId } from './local.js'

export interface AuthUser { id: string; name: string; email: string; role: 'admin' | 'user' }
export interface ApiKeyInfo { id: string; scopes: string[] }

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser
      apiKey?: ApiKeyInfo
      /** Signed in with a session cookie: its id, and when the person last proved who they are. */
      sessionId?: string
      authAt?: number
    }
  }
}

// The __Host- prefix makes browsers refuse the cookie unless it is Secure, host-only and on path "/".
export const SESSION_COOKIE = config.secureCookies ? '__Host-confluo_session' : 'confluo_session'

export function parseCookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim())
  }
  return out
}

export function createSession(res: Response, req: Request, userId: string) {
  const token = randomToken(32)
  const expires = new Date(Date.now() + config.sessionDays * 86400_000)
  run('INSERT INTO sessions (id, user_id, token_hash, user_agent, ip, expires_at, last_seen_at, created_at, auth_at) VALUES (?,?,?,?,?,?,?,?,?)', [
    newId(), userId, sha256(token), String(req.headers['user-agent'] ?? '').slice(0, 300), req.ip ?? null, expires.toISOString(), now(), now(), now(),
  ])
  res.cookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, expires, path: '/' })
}

export function destroySession(req: Request, res: Response) {
  const token = parseCookies(req)[SESSION_COOKIE]
  if (token) run('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)])
  res.clearCookie(SESSION_COOKIE, { path: '/' })
}

function userFromSession(req: Request): { user: AuthUser; sid: string; authAt: number } | null {
  const token = parseCookies(req)[SESSION_COOKIE]
  if (!token) return null
  const row = one<any>(
    `SELECT s.id sid, s.expires_at, s.last_seen_at, s.created_at, s.auth_at, u.id, u.name, u.email, u.role FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND u.status = 'active'`,
    [sha256(token)],
  )
  if (!row || Date.parse(row.expires_at) < Date.now()) return null
  // Local mode: only the owner of this computer is ever signed in (sessions of other accounts, left
  // from when this installation was used with accounts, do not count).
  if (config.localMode && row.id !== localOwnerId()) return null
  if (Date.now() - Date.parse(row.created_at) > config.sessionMaxDays * 86400_000) {
    run('DELETE FROM sessions WHERE id = ?', [row.sid])
    return null
  }
  // Sliding expiry, written at most once per hour.
  if (Date.now() - Date.parse(row.last_seen_at) > 3600_000) {
    run('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?', [now(), new Date(Date.now() + config.sessionDays * 86400_000).toISOString(), row.sid])
  }
  return { user: { id: row.id, name: row.name, email: row.email, role: row.role }, sid: row.sid, authAt: Date.parse(row.auth_at ?? row.created_at) }
}

/** Loads the user when present; never fails. */
export function loadUser(req: Request, _res: Response, next: NextFunction) {
  const s = userFromSession(req)
  req.user = s?.user
  req.sessionId = s?.sid
  req.authAt = s?.authAt
  next()
}

/**
 * "Sudo mode": actions that would let someone who got hold of a signed-in browser keep or widen
 * their access (API keys, two-factor setup, linking a Google account, administration, backups) need
 * the person to have signed in, or re-confirmed with their password, a code or Google, in the last
 * few minutes. In local mode there is no password to confirm and nobody else can be signed in: the
 * session comes from the one-time key that only this computer's user can read (lib/local.ts).
 */
export const RECENT_AUTH_MS = 15 * 60_000
export const hasRecentAuth = (req: Request) => !!req.sessionId && (config.localMode
  || (req.authAt !== undefined && Number.isFinite(req.authAt) && Date.now() - req.authAt < RECENT_AUTH_MS))

export function requireRecentAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'UNAUTHENTICATED', 'Sign in required'))
  if (!hasRecentAuth(req)) return next(new HttpError(403, 'REAUTH_REQUIRED', 'Confirm it is you to continue'))
  next()
}

export const assertRecentAuth = (req: Request) => {
  if (!hasRecentAuth(req)) throw new HttpError(403, 'REAUTH_REQUIRED', 'Confirm it is you to continue')
}

export function markReauth(req: Request) {
  if (!req.sessionId) return
  run('UPDATE sessions SET auth_at = ? WHERE id = ?', [now(), req.sessionId])
  req.authAt = Date.now()
}

export function requireUser(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'UNAUTHENTICATED', 'Sign in required'))
  // Cookie auth: block cross-site form posts. Browsers cannot add this header cross-origin without CORS.
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-confluo'] !== '1') {
    return next(forbidden('Missing CSRF header'))
  }
  next()
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (req.user?.role !== 'admin') return next(forbidden('Administrator access required'))
  next()
}

export const API_KEY_PREFIX = 'cfl_'

export function requireApiKey(scope: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? ''
    const key = header.startsWith('Bearer ') ? header.slice(7).trim() : String(req.headers['x-api-key'] ?? '')
    if (!key.startsWith(API_KEY_PREFIX)) return next(new HttpError(401, 'API_KEY_REQUIRED', 'Send your API key as "Authorization: Bearer cfl_..."'))
    const row = one<any>(
      `SELECT k.*, u.name, u.email, u.role FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.key_hash = ? AND u.status = 'active'`, [sha256(key)],
    )
    // Local mode: like sessions, only the keys of this computer's owner count.
    if (!row || row.revoked_at || (row.expires_at && Date.parse(row.expires_at) < Date.now())
      || (config.localMode && row.user_id !== localOwnerId())) {
      return next(new HttpError(401, 'API_KEY_INVALID', 'Invalid, expired or revoked API key'))
    }
    const scopes: string[] = JSON.parse(row.scopes)
    if (!scopes.includes(scope)) return next(forbidden(`This key lacks the "${scope}" scope`))
    run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', [now(), row.id])
    req.user = { id: row.user_id, name: row.name, email: row.email, role: row.role }
    req.apiKey = { id: row.id, scopes }
    next()
  }
}
