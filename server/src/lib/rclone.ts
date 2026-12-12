/**
 * Google Drive without a Google Cloud project: Confluo drives the open-source `rclone` tool, whose
 * own Google sign-in is already approved by Google. The Google token never touches the command line
 * (other local users could read it from the process list) nor any config file: it lives encrypted in
 * Confluo's database and reaches rclone only through the environment of each call.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { HttpError } from './http.js'

export const RCLONE_REMOTE = 'confluog'
/** Same Google account, but rooted at "Shared with me". */
export const RCLONE_SHARED = 'confluos'

let bundled: string | null | undefined
/**
 * Which rclone to run: RCLONE_BIN if set; otherwise the one the Linux packages ship next to their
 * Node runtime (a tested version, whatever the distribution offers); otherwise `rclone` from the PATH.
 */
export function rcloneBin() {
  if (process.env.RCLONE_BIN) return process.env.RCLONE_BIN
  if (bundled === undefined) {
    const candidate = path.join(path.dirname(process.execPath), process.platform === 'win32' ? 'rclone.exe' : 'rclone')
    bundled = fs.existsSync(candidate) ? candidate : null
  }
  return bundled ?? 'rclone'
}

let available: boolean | null = null
let availableAt = 0
/** Whether rclone is installed (cached for a minute, so installing it does not need a restart). */
export function rcloneAvailable() {
  if (available !== null && Date.now() - availableAt < 60_000) return available
  try {
    const r = spawnSync(rcloneBin(), ['version'], { timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'], env: baseEnv() })
    available = r.status === 0
  } catch {
    available = false
  }
  availableAt = Date.now()
  return available
}

function baseEnv(): NodeJS.ProcessEnv {
  // Only what rclone needs: no Confluo secrets (SESSION_SECRET, ENCRYPTION_KEY...) are inherited.
  const keep = ['PATH', 'HOME', 'LANG', 'TMPDIR', 'SYSTEMROOT', 'XDG_RUNTIME_DIR', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE']
  const env: NodeJS.ProcessEnv = {}
  for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k]
  return env
}

/** Environment that defines the two remotes for one Google account. */
export function remoteEnv(token: string): NodeJS.ProcessEnv {
  const env = baseEnv()
  for (const [name, shared] of [[RCLONE_REMOTE, false], [RCLONE_SHARED, true]] as const) {
    const p = `RCLONE_CONFIG_${name.toUpperCase()}_`
    env[`${p}TYPE`] = 'drive'
    env[`${p}SCOPE`] = 'drive'
    env[`${p}TOKEN`] = token
    if (shared) env[`${p}SHARED_WITH_ME`] = 'true'
  }
  return env
}

/** Common flags: in-memory config (nothing written to disk), quiet, no interactive prompts. */
const COMMON = ['--config', '', '--ask-password=false', '-q']

export class RcloneError extends Error {}

/** Every rclone process costs tens of MB of memory: past the limits below, requests wait their turn. */
export class RcloneBusyError extends HttpError {
  constructor() { super(503, 'BUSY', 'Too many Google Drive operations at once. Try again in a moment.') }
}

/** Who is asking for an rclone process: one person (or, for public links, one network). */
export interface Actor { key: string; anonymous: boolean }
/** Set for every request in app.ts (read lazily, so API-key users are known by then). */
export const actorContext = new AsyncLocalStorage<() => Actor>()
const SERVER: Actor = { key: 'server', anonymous: false }
const currentActor = () => actorContext.getStore()?.() ?? SERVER

/**
 * Counting semaphore with a bounded, time-limited waiting line and a fair share: one person can hold
 * at most half of the slots, and visitors of public links (anonymous) a third between all of them.
 * Someone who opens many slow downloads, or a public link shared everywhere, therefore cannot leave
 * everybody else without Google Drive; and free slots go first to the oldest waiter who is within
 * their share.
 */
export class Gate {
  private active = 0
  private anon = 0
  private byKey = new Map<string, number>()
  private line: { actor: Actor; go: () => void }[] = []
  readonly perActor: number
  readonly anonymousMax: number
  constructor(readonly max: number, private maxWaiting = 200, private waitMs = 90_000) {
    this.perActor = Math.max(1, Math.ceil(max / 2))
    this.anonymousMax = Math.max(1, Math.ceil(max / 3))
  }
  get running() { return this.active }
  get waiting() { return this.line.length }
  private fits(a: Actor) {
    return this.active < this.max && (this.byKey.get(a.key) ?? 0) < this.perActor && (!a.anonymous || this.anon < this.anonymousMax)
  }
  private take(a: Actor) {
    this.active++
    if (a.anonymous) this.anon++
    this.byKey.set(a.key, (this.byKey.get(a.key) ?? 0) + 1)
  }
  private drop(a: Actor) {
    this.active--
    if (a.anonymous) this.anon--
    const n = (this.byKey.get(a.key) ?? 1) - 1
    if (n > 0) this.byKey.set(a.key, n)
    else this.byKey.delete(a.key)
  }
  private pump() {
    for (let i = 0; i < this.line.length && this.active < this.max;) {
      const w = this.line[i]
      if (this.fits(w.actor)) {
        this.line.splice(i, 1)
        this.take(w.actor)
        w.go()
      } else i++
    }
  }
  async enter(actor: Actor = currentActor()): Promise<() => void> {
    if (!this.line.length && this.fits(actor)) this.take(actor)
    else {
      // The line is bounded, and nobody may fill more than half of it.
      if (this.line.length >= this.maxWaiting || this.line.filter((w) => w.actor.key === actor.key).length >= Math.ceil(this.maxWaiting / 2)) {
        throw new RcloneBusyError()
      }
      await new Promise<void>((resolve, reject) => {
        const w = { actor, go: () => { clearTimeout(timer); resolve() } }
        const timer = setTimeout(() => {
          const i = this.line.indexOf(w)
          if (i >= 0) this.line.splice(i, 1)
          reject(new RcloneBusyError())
        }, this.waitMs)
        this.line.push(w)
        this.pump()
      })
    }
    let released = false
    return () => {
      if (released) return
      released = true
      this.drop(actor)
      this.pump()
    }
  }
}

const limit = (v: string | undefined, d: number) => Math.max(1, Math.min(64, Math.floor(Number(v)) || d))
/**
 * Downloads, uploads and everything else (listing, quota, deleting) each have their own slots.
 * Copying from one Google account to another holds a download while it waits for an upload: with a
 * single pool for both, six such copies at once would wait for each other forever.
 */
export const downloadGate = new Gate(limit(process.env.RCLONE_MAX_TRANSFERS, 6))
export const uploadGate = new Gate(limit(process.env.RCLONE_MAX_TRANSFERS, 6))
export const opsGate = new Gate(limit(process.env.RCLONE_MAX_OPS, 4))
/** Listing a huge folder must not be able to fill the server's memory. */
const MAX_OUTPUT = 64 * 1024 * 1024

export async function rcloneRun(token: string, args: string[], input?: Readable, timeoutMs = 5 * 60_000): Promise<string> {
  const release = await (input ? uploadGate : opsGate).enter()
  try {
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(rcloneBin(), [...args, ...COMMON], { env: remoteEnv(token), stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true })
      const out: Buffer[] = []
      let size = 0
      const err: Buffer[] = []
      const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
      child.stdout!.on('data', (b: Buffer) => {
        size += b.length
        if (size > MAX_OUTPUT) { child.kill('SIGKILL'); return reject(new RcloneError('rclone answered with too much data')) }
        out.push(b)
      })
      child.stderr!.on('data', (b) => { if (err.length < 64) err.push(b) })
      child.on('error', (e) => { clearTimeout(timer); reject(new RcloneError(`rclone could not start: ${e.message}`)) })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve(Buffer.concat(out).toString('utf8'))
        else reject(new RcloneError(cleanError(Buffer.concat(err).toString('utf8')) || `rclone exited with code ${code}`))
      })
      if (input) {
        input.on('error', (e) => { child.kill('SIGKILL'); reject(e) })
        child.stdin!.on('error', () => undefined)
        input.pipe(child.stdin!)
      }
    })
  } finally {
    release()
  }
}

/** Streams rclone's stdout (used for downloads); the stream errors if rclone fails. */
export async function rcloneStream(token: string, args: string[]): Promise<Readable> {
  const release = await downloadGate.enter()
  let child: ChildProcess
  try {
    child = spawn(rcloneBin(), [...args, ...COMMON], { env: remoteEnv(token), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  } catch (e) {
    release()
    throw e
  }
  const err: Buffer[] = []
  child.stderr!.on('data', (b) => { if (err.length < 64) err.push(b) })
  const out = child.stdout!
  child.on('error', (e) => { release(); out.destroy(new RcloneError(`rclone could not start: ${e.message}`)) })
  child.on('close', (code) => {
    release()
    if (code !== 0) out.destroy(new RcloneError(cleanError(Buffer.concat(err).toString('utf8')) || `rclone exited with code ${code}`))
  })
  // If the reader goes away (client closed the download), stop rclone too.
  out.on('close', () => { if (child.exitCode === null) child.kill() })
  return out
}

function cleanError(s: string) {
  // Keep the last meaningful line and never echo anything that looks like a token.
  const line = s.split(/\r?\n/).map((l) => l.replace(/^\S+ \S+ (ERROR|NOTICE|INFO)\s*:\s*/, '').trim()).filter(Boolean).pop() ?? ''
  return line.replace(/"(access|refresh)_token"\s*:\s*"[^"]*"/g, '"$1_token":"…"').slice(0, 300)
}

/* ---------------- Google sign-in through rclone (only from the server's own screen) ---------------- */

export interface AuthFlow {
  id: string
  url: string | null
  status: 'starting' | 'waiting' | 'done' | 'error' | 'cancelled'
  token: string | null
  error: string | null
  startedAt: number
  child: ChildProcess | null
}

let current: AuthFlow | null = null
const FLOW_TTL = 5 * 60_000

/**
 * Starts `rclone authorize drive`. rclone listens on 127.0.0.1:53682 for Google's answer, so the
 * browser that signs in must be on this same device. Only one sign-in can run at a time.
 */
export function startAuthorize(id: string): Promise<AuthFlow> {
  if (current && (current.status === 'starting' || current.status === 'waiting')) {
    if (Date.now() - current.startedAt < FLOW_TTL) throw new RcloneError('Another Google sign-in is in progress. Finish it or wait a few minutes.')
    cancelAuthorize(current.id)
  }
  const flow: AuthFlow = { id, url: null, status: 'starting', token: null, error: null, startedAt: Date.now(), child: null }
  current = flow
  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      child = spawn(rcloneBin(), ['authorize', 'drive', '--auth-no-open-browser', ...COMMON.filter((a) => a !== '-q')], { env: baseEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (e) {
      flow.status = 'error'; flow.error = e instanceof Error ? e.message : String(e)
      return resolve(flow)
    }
    flow.child = child
    let text = ''
    let settled = false
    const settle = () => { if (!settled) { settled = true; resolve(flow) } }
    const onData = (b: Buffer) => {
      text += b.toString('utf8')
      if (text.length > 200_000) text = text.slice(-100_000)
      const m = text.match(/(http:\/\/127\.0\.0\.1:53682\/auth\?state=[\w-]+)/)
      if (m && !flow.url) { flow.url = m[1]; flow.status = 'waiting'; settle() }
      const tok = text.match(/--->\s*([\s\S]*?)\s*<---/)
      if (tok && !flow.token) {
        const token = parseToken(tok[1])
        if (token) { flow.token = token; flow.status = 'done' } else { flow.status = 'error'; flow.error = 'rclone returned an unexpected answer' }
      }
    }
    child.stdout!.on('data', onData)
    child.stderr!.on('data', onData)
    const timer = setTimeout(() => cancelAuthorize(flow.id), FLOW_TTL)
    child.on('error', (e) => { flow.status = 'error'; flow.error = `rclone could not start: ${e.message}`; clearTimeout(timer); settle() })
    child.on('close', () => {
      clearTimeout(timer)
      flow.child = null
      if (flow.status === 'starting' || flow.status === 'waiting') { flow.status = 'error'; flow.error = cleanError(text) || 'Google sign-in did not finish' }
      settle()
    })
    setTimeout(settle, 15_000)
  })
}

export function getAuthorize(id: string) {
  return current?.id === id ? current : null
}

/** Hands the token over once; the flow is forgotten afterwards. */
export function takeToken(id: string) {
  if (current?.id !== id || current.status !== 'done' || !current.token) return null
  const t = current.token
  current = null
  return t
}

export function cancelAuthorize(id: string) {
  if (current?.id !== id) return
  current.child?.kill()
  if (current.status === 'starting' || current.status === 'waiting') current.status = 'cancelled'
  current = null
}

/** rclone prints the token as JSON, or (newer versions) as base64 of {"token": "<json>"}. */
export function parseToken(blob: string): string | null {
  const s = blob.trim()
  const valid = (t: string) => {
    try { const j = JSON.parse(t); return typeof j?.access_token === 'string' && typeof j?.refresh_token === 'string' ? JSON.stringify(j) : null } catch { return null }
  }
  if (s.startsWith('{')) return valid(s)
  try {
    const decoded = Buffer.from(s, 'base64').toString('utf8')
    const j = JSON.parse(decoded)
    if (typeof j?.token === 'string') return valid(j.token)
    return valid(decoded)
  } catch {
    return null
  }
}
