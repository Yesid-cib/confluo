import { config } from './config.js'
import { migrate, one } from './db.js'
import { createApp } from './app.js'
import { announceSetupCode } from './lib/setup.js'
import { initLocalMode } from './lib/local.js'

migrate()
// Local mode (desktop app): no sign-in; the owner exists from the start (see lib/local.ts).
if (config.localMode) initLocalMode()
const app = createApp()
const server = app.listen(config.port, config.host, () => {
  console.log(`Confluo listening on http://${config.host}:${config.port} (public URL ${config.publicUrl})`)
  if (config.localMode) console.log('Modo local: Confluo se abre sin iniciar sesión, solo desde este equipo (orden «confluo» o menú de aplicaciones).')
  else if (one<{ c: number }>('SELECT COUNT(*) c FROM users')!.c === 0) announceSetupCode(config.port)
})
// Large uploads can take a long time, so there is no total-time limit; instead a connection
// that sends nothing for 5 minutes is closed (slow-loris protection), and headers must arrive in 60 s.
server.requestTimeout = 0
server.headersTimeout = 60_000
server.timeout = 5 * 60_000
server.keepAliveTimeout = 10_000

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => server.close(() => process.exit(0)))
}
