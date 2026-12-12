import fs from 'node:fs'
import path from 'node:path'
import express, { type NextFunction, type Request, type Response } from 'express'
import { config } from './config.js'
import { loadUser, requireUser } from './lib/auth.js'
import { HttpError, forbidden } from './lib/http.js'
import { hostGuard } from './lib/hostguard.js'
import { clientKey } from './lib/limit.js'
import { actorContext } from './lib/rclone.js'
import { accountsRouter, storageRouter } from './routes/accounts.js'
import { authRouter, oauthRouter } from './routes/auth.js'
import { driveRouter } from './routes/drive.js'
import { googleLocalRouter } from './routes/google-local.js'
import { filesRouter, foldersRouter } from './routes/files.js'
import { activityRouter, adminRouter, keysRouter } from './routes/misc.js'
import { invitesRouter, publicRouter, sharesRouter } from './routes/sharing.js'
import { uploadsRouter } from './routes/uploads.js'
import { v1Router } from './routes/v1.js'

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', config.trustProxy)

  app.use((req, res, next) => {
    // Public share pages and their content may be embedded on other sites (iframe embeds).
    const embeddable = req.path.startsWith('/s/') || req.path.startsWith('/api/public/')
    if (!embeddable) res.setHeader('X-Frame-Options', 'SAMEORIGIN')
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
      "media-src 'self' blob:", "font-src 'self' data:", "connect-src 'self'", "frame-src 'self'", "worker-src 'self'",
      "object-src 'none'", "base-uri 'self'", "form-action 'self'", `frame-ancestors ${embeddable ? '*' : "'self'"}`,
    ].join('; '))
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    // Other sites may not load our files or API responses as resources (only public links are embeddable).
    res.setHeader('Cross-Origin-Resource-Policy', embeddable ? 'cross-origin' : 'same-origin')
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()')
    if (config.secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
    next()
  })

  // DNS rebinding: only answer to the names this server is known by (see lib/hostguard.ts).
  app.use(hostGuard)

  // Anti-CSRF for every cookie-authenticated write, signed in or not (login, logout, share unlock...).
  // Cross-site pages cannot add a custom header without a CORS preflight, which this server never grants.
  app.use('/api', (req, _res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/v1/')) return next()
    if (req.headers['x-confluo'] !== '1') return next(forbidden('Missing CSRF header'))
    next()
  })

  app.get('/api/health', (_req, res) => res.json({ ok: true }))

  // The upload endpoints stream request bodies, so JSON parsing must not consume them.
  const json = express.json({ limit: '1mb' })
  app.use('/api', (req, res, next) => (req.path.startsWith('/uploads') || req.path.startsWith('/v1/files') ? next() : json(req, res, next)))
  app.use('/api', loadUser)
  // Whom each rclone process is for, so that one person, or a public link, cannot take every slot.
  app.use('/api', (req, _res, next) => actorContext.run(() => ({ key: req.user ? `u:${req.user.id}` : `ip:${clientKey(req.ip)}`, anonymous: !req.user }), next))

  // Public API (API keys) and public share links (no login).
  app.use('/api/v1', (_req, res, next) => { res.setHeader('Access-Control-Allow-Origin', '*'); next() }, v1Router)
  app.use('/api/public', publicRouter)
  app.use('/api/auth', authRouter)
  app.use('/api/oauth', oauthRouter)
  app.use('/api/google-local', googleLocalRouter)

  // Everything below needs a signed-in user.
  app.use('/api/accounts', requireUser, accountsRouter)
  app.use('/api/storage', requireUser, storageRouter)
  app.use('/api/drive', requireUser, driveRouter)
  app.use('/api/folders', requireUser, foldersRouter)
  app.use('/api/uploads', requireUser, uploadsRouter)
  app.use('/api/shares', requireUser, sharesRouter)
  app.use('/api/invites', requireUser, invitesRouter)
  app.use('/api/keys', requireUser, keysRouter)
  app.use('/api/activity', requireUser, activityRouter)
  app.use('/api/admin', requireUser, adminRouter)
  app.use('/api', requireUser, filesRouter)

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'NOT_FOUND', 'Unknown API route')))

  // Single-page app.
  if (fs.existsSync(path.join(config.webDist, 'index.html'))) {
    app.use(express.static(config.webDist, { index: false, maxAge: '1h', setHeaders: (res, file) => { if (file.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable') } }))
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(config.webDist, 'index.html')))
  } else {
    app.get('/', (_req, res) => res.type('text').send('Confluo API is running. Build the web app (npm run build) or start the Vite dev server.'))
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return res.destroy()
    if (err instanceof HttpError) return res.status(err.status).json({ code: err.code, message: err.message })
    const e = err as any
    if (e?.type === 'entity.parse.failed') return res.status(400).json({ code: 'BAD_JSON', message: 'Malformed JSON body' })
    // A value of the wrong type that reached a SQL parameter is the client's mistake, not a server fault.
    if (e instanceof TypeError && /cannot be bound|bind/i.test(e.message)) return res.status(400).json({ code: 'VALIDATION', message: 'Invalid value in request' })
    console.error('[error]', req.method, req.originalUrl, err)
    res.status(500).json({ code: 'INTERNAL', message: 'Unexpected server error' })
  })
  return app
}
