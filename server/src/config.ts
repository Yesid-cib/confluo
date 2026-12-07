import fs from 'node:fs'
import path from 'node:path'

function loadDotEnv() {
  for (const file of [path.resolve('.env'), path.resolve('..', '.env')]) {
    if (!fs.existsSync(file)) continue
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
      if (!m || process.env[m[1]] !== undefined) continue
      process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
    }
  }
}
loadDotEnv()

const num = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : d)
const bool = (v: string | undefined, d: boolean) => (v === undefined || v === '' ? d : ['1', 'true', 'yes'].includes(v.toLowerCase()))

// Everything this process writes (database, volumes, backups, secrets) is private to its OS user.
process.umask(0o077)

const dataDir = path.resolve(process.env.DATA_DIR || './data')
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
fs.chmodSync(dataDir, 0o700)

function secret(name: string): string {
  const v = process.env[name]
  if (v && v.length >= 32) return v
  // Generate once and persist inside the data dir so restarts keep working.
  const file = path.join(dataDir, `.${name.toLowerCase()}`)
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim()
  const generated = crypto.getRandomValues(new Uint8Array(48)).reduce((s, b) => s + b.toString(16).padStart(2, '0'), '')
  fs.writeFileSync(file, generated, { mode: 0o600 })
  if (v) console.warn(`[config] ${name} is shorter than 32 chars; using a generated value instead.`)
  return generated
}

export const config = {
  port: num(process.env.PORT, 8080),
  host: process.env.HOST || '0.0.0.0',
  publicUrl: (process.env.PUBLIC_URL || `http://localhost:${num(process.env.PORT, 8080)}`).replace(/\/$/, ''),
  dataDir,
  dbFile: path.join(dataDir, 'confluo.db'),
  volumesDir: path.join(dataDir, 'volumes'),
  sessionSecret: secret('SESSION_SECRET'),
  encryptionKey: secret('ENCRYPTION_KEY'),
  sessionDays: num(process.env.SESSION_DAYS, 30),
  maxUploadBytes: num(process.env.MAX_UPLOAD_BYTES, 10 * 1024 ** 3),
  /**
   * open: anyone can sign up · approval: new accounts wait until an administrator approves them
   * (default; the server cannot verify emails) · closed: no sign-ups. ALLOW_REGISTRATION=false means closed.
   */
  registration: (['open', 'approval', 'closed'].includes(process.env.REGISTRATION ?? '') ? process.env.REGISTRATION
    : bool(process.env.ALLOW_REGISTRATION, true) ? 'approval' : 'closed') as 'open' | 'approval' | 'closed',
  /** Sessions slide with use, but never live longer than this in total. */
  sessionMaxDays: num(process.env.SESSION_MAX_DAYS, 90),
  /** Extra directories an admin may use as "local disk" volumes, comma separated. */
  localRoots: (process.env.LOCAL_ROOTS || '').split(',').map((s) => s.trim()).filter(Boolean).map((p) => path.resolve(p)),
  webDist: path.resolve(process.env.WEB_DIST || path.join(import.meta.dirname, '..', '..', 'web', 'dist')),
  secureCookies: bool(process.env.SECURE_COOKIES, (process.env.PUBLIC_URL || '').startsWith('https://')),
  quotaStaleMs: 5 * 60_000,
  /** Encrypt file contents before they reach any provider (Google Drive, S3, WebDAV, local disk). */
  encryptFiles: bool(process.env.ENCRYPT_FILES, true),
  /** How many Google accounts one user may link (each adds its free space to the shared pool). */
  maxGoogleAccounts: Math.max(1, Math.min(20, num(process.env.MAX_GOOGLE_ACCOUNTS, 4))),
}
fs.mkdirSync(config.volumesDir, { recursive: true, mode: 0o700 })
fs.chmodSync(config.volumesDir, 0o700)
