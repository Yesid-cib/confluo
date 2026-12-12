/**
 * Security round 5: DNS rebinding, taking over a fresh server, borrowed sessions ("sudo mode"),
 * distributed guessing (IPv6, botnets), denial of service through rclone and hostile WebDAV servers,
 * and downloads disguised as previews. Each test starts from a real attack.
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { AddressInfo } from 'node:net'

const skipRclone = process.platform === 'win32' ? 'the fake rclone is a shell script' : false
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'confluo-sec5-'))
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'confluo-sec5-rclone-'))
const bin = path.join(state, 'rclone')
fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${path.join(import.meta.dirname, 'fixtures', 'fake-rclone.mjs')}" "${state}" "$@"\n`, { mode: 0o755 })
process.env.DATA_DIR = dataDir
process.env.CONFLUO_DB = ':memory:'
process.env.RCLONE_BIN = bin
process.env.PUBLIC_URL = 'https://drive.example.org'
process.env.SECURE_COOKIES = 'false'
process.env.ALLOWED_HOSTS = 'files.example.net, *.lan.example'
delete process.env.REGISTRATION
delete process.env.GOOGLE_CLIENT_ID
delete process.env.GOOGLE_CLIENT_SECRET

// Who each fake Google token belongs to (answers Drive's "about" call).
const people: Record<string, { emailAddress: string; displayName: string; permissionId: string }> = {}
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url.startsWith('https://www.googleapis.com/drive/v3/about')) {
    const tok = String(new Headers(init?.headers).get('authorization')).replace('Bearer ', '')
    return people[tok] ? Response.json({ user: people[tok] }) : new Response('{}', { status: 401 })
  }
  return realFetch(input, init)
}) as typeof fetch

const { migrate, run, one } = await import('../src/db.js')
const { createApp } = await import('../src/app.js')
const { loadAllowedHosts } = await import('../src/lib/hostguard.js')
const { clientKey } = await import('../src/lib/limit.js')
const { Gate, RcloneBusyError, downloadGate } = await import('../src/lib/rclone.js')
const { storeFile } = await import('../src/services/files.js')
const { Readable } = await import('node:stream')
const { isPrivateAddress } = await import('../src/lib/netguard.js')
const { RDriveDriver } = await import('../src/drivers/rdrive.js')
const { WebDavDriver, tag } = await import('../src/drivers/webdav.js')

let base = ''
let port = 0
let server: http.Server

class Client {
  cookies = new Map<string, string>()
  constructor(private extra: Record<string, string> = {}) {}
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { 'x-confluo': '1', ...this.extra, ...headers }
    if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    let payload: any = body
    if (body !== undefined && !(body instanceof Uint8Array)) { h['content-type'] = 'application/json'; payload = JSON.stringify(body) }
    const res = await realFetch(base + url, { method, headers: h, body: payload, redirect: 'manual' })
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';')
      const i = kv.indexOf('=')
      if (/expires=Thu, 01 Jan 1970/i.test(c)) this.cookies.delete(kv.slice(0, i)); else this.cookies.set(kv.slice(0, i), kv.slice(i + 1))
    }
    const type = res.headers.get('content-type') ?? ''
    return { status: res.status, headers: res.headers, data: (type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer())) as any }
  }
  upload(name: string, content: string, type = 'text/plain') {
    return this.req('POST', '/api/uploads', new Uint8Array(Buffer.from(content)), { 'x-file-name': encodeURIComponent(name), 'content-type': type })
  }
}

/** A request with full control of the Host header (what a browser sends after DNS rebinding). */
function hostReq(hostHeader: string, url: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: url, method: opts.method ?? 'GET', setHost: false, headers: { host: hostHeader, 'x-confluo': '1', ...opts.headers } }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (d) => { body += d })
      res.on('end', () => resolve({ status: res.statusCode!, body, headers: res.headers }))
    })
    r.on('error', reject)
    r.end(opts.body)
  })
}

/** HTTP/1.0 request over a raw socket (what nginx's bare default sends to the app). */
function http10(url: string, hostHeader: string) {
  return new Promise<string>((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => sock.write(`GET ${url} HTTP/1.0\r\nHost: ${hostHeader}\r\n\r\n`))
    let buf = ''
    sock.on('data', (d) => { buf += d })
    sock.on('end', () => resolve(buf))
    sock.on('error', reject)
  })
}

const PASS = 'Montaña-Clara-2026'
/** "Another device": arriving through a proxy (trusted on loopback), so the app sees the real client address. */
const remote = (ip: string) => new Client({ 'x-forwarded-for': ip })
const ageSession = (userId: string, minutes = 20) =>
  run('UPDATE sessions SET auth_at = ? WHERE user_id = ?', [new Date(Date.now() - minutes * 60_000).toISOString(), userId])

function person(n: number) {
  const tok = `tok5-${n}`
  people[tok] = { emailAddress: `persona${n}@gmail.com`, displayName: `Persona ${n}`, permissionId: `perm5-${n}` }
  return JSON.stringify({ access_token: tok, refresh_token: `r${n}`, token_type: 'Bearer', expiry: '2030-01-01T00:00:00Z' })
}

/** Start a Google sign-in on the device, "approve" it in the fake Google, then poll until it ends. */
async function google(c: Client, n: number, flow: 'login' | 'connect' | 'reauth') {
  const token = person(n)
  const start = await c.req('POST', '/api/google-local/start', { flow })
  if (start.status !== 200) return start
  fs.writeFileSync(path.join(state, 'approve'), token)
  for (let i = 0; i < 100; i++) {
    const r = await c.req('GET', `/api/google-local/${start.data.id}`)
    if (r.data.status !== 'waiting') return r
    await new Promise((res) => setTimeout(res, 50))
  }
  throw new Error('sign-in never finished')
}

const admin = new Client()
let adminId = ''

before(async () => {
  migrate()
  server = createApp().listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  port = (server.address() as AddressInfo).port
  base = `http://127.0.0.1:${port}`
})
after(() => server.close())

describe('Seguridad · ronda 5', () => {
  /* ---------------- A fresh server must not be taken over ---------------- */

  it('S01 Servidor recién instalado: desde otro equipo, crear la primera cuenta exige el código de configuración', async () => {
    const intruder = remote('203.0.113.7')
    const info = (await intruder.req('GET', '/api/auth/me')).data.server
    assert.equal(info.setup, true)
    assert.equal(info.setupCodeRequired, true)
    const noCode = await intruder.req('POST', '/api/auth/register', { name: 'Intruso', email: 'intruso@example.com', password: PASS })
    assert.equal(noCode.status, 403)
    assert.equal(noCode.data.code, 'SETUP_CODE_REQUIRED')
    const wrong = await intruder.req('POST', '/api/auth/register', { name: 'Intruso', email: 'intruso@example.com', password: PASS, setupCode: 'AAAA-BBBB-CCCC-DDDD' })
    assert.equal(wrong.data.code, 'SETUP_CODE_INVALID')
    // Guessing is capped per client: 80 random bits and 5 tries every 15 minutes.
    for (let i = 0; i < 4; i++) await intruder.req('POST', '/api/auth/register', { name: 'I', email: 'intruso@example.com', password: PASS, setupCode: `ZZZZ-ZZZZ-ZZZZ-ZZZ${i + 2}` })
    assert.equal((await intruder.req('POST', '/api/auth/register', { name: 'I', email: 'intruso@example.com', password: PASS, setupCode: 'x' })).status, 429)
    assert.equal(one<{ c: number }>('SELECT COUNT(*) c FROM users')!.c, 0)
    // The code is kept where only the server's own OS user can read it.
    const file = path.join(dataDir, '.setup-code')
    assert.match(fs.readFileSync(file, 'utf8').trim(), /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/)
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0)
  })

  it('S02 Desde el propio equipo no hace falta el código, y en cuanto existe la primera cuenta el código deja de servir', async () => {
    assert.equal((await admin.req('GET', '/api/auth/me')).data.server.setupCodeRequired, false)
    const code = fs.readFileSync(path.join(dataDir, '.setup-code'), 'utf8').trim()
    // The owner, from another computer, with the code (spaces and lower case do not matter).
    const owner = remote('198.51.100.20')
    const r = await owner.req('POST', '/api/auth/register', { name: 'Dueña', email: 'duena@example.com', password: PASS, setupCode: ` ${code.toLowerCase()} ` })
    assert.equal(r.status, 201, JSON.stringify(r.data))
    const me = (await owner.req('GET', '/api/auth/me')).data.user
    assert.equal(me.role, 'admin')
    adminId = me.id
    assert.equal(fs.existsSync(path.join(dataDir, '.setup-code')), false, 'the code must be erased')
    for (const [k, v] of owner.cookies) admin.cookies.set(k, v)
    assert.equal((await admin.req('POST', '/api/accounts/local', { label: 'Disco' })).status, 201)
    // Later accounts are ordinary ones that wait for approval, with or without the old code.
    const late = await remote('203.0.113.9').req('POST', '/api/auth/register', { name: 'Tarde', email: 'tarde@example.com', password: PASS, setupCode: code })
    assert.equal(late.status, 202)
    assert.equal(one<{ role: string; status: string }>('SELECT role, status FROM users WHERE email = ?', ['tarde@example.com'])!.status, 'pending')
  })

  it('S03 Con Google OAuth configurado, un servidor vacío tampoco se entrega al primero que entre con Google', async () => {
    // A fresh database, so the server has no accounts again.
    const saved = one<{ c: number }>('SELECT COUNT(*) c FROM users')!.c
    assert.ok(saved > 0)
    process.env.GOOGLE_CLIENT_ID = 'cid'
    process.env.GOOGLE_CLIENT_SECRET = 'secret'
    try {
      run('PRAGMA foreign_keys = OFF')
      const users = (await import('../src/db.js')).all<any>('SELECT * FROM users')
      run('DELETE FROM users')
      try {
        const r = await remote('203.0.113.30').req('GET', '/api/oauth/google/start?flow=login')
        assert.equal(r.status, 302)
        assert.match(String(r.headers.get('location')), /^\/register\?error=setup_code/)
        // A sign-in that was started as a plain "login" cannot create the first account at the callback.
        const st = 'state-login-123'
        run('INSERT INTO oauth_states (state_hash, user_id, flow, expires_at) VALUES (?,?,?,?)', [crypto.createHash('sha256').update(st).digest('hex'), null, 'login', new Date(Date.now() + 60_000).toISOString()])
        const cb = await remote('203.0.113.30').req('GET', `/api/oauth/google/callback?state=${st}&code=x`, undefined, { cookie: `confluo_oauth=${st}` })
        assert.match(String(cb.headers.get('location')), /^\/register\?error=setup_code/)
        assert.equal(one<{ c: number }>('SELECT COUNT(*) c FROM users')!.c, 0)
      } finally {
        for (const u of users) run(`INSERT INTO users (${Object.keys(u).join(',')}) VALUES (${Object.keys(u).map(() => '?').join(',')})`, Object.values(u))
        run('PRAGMA foreign_keys = ON')
      }
    } finally {
      delete process.env.GOOGLE_CLIENT_ID
      delete process.env.GOOGLE_CLIENT_SECRET
    }
  })

  /* ---------------- DNS rebinding ---------------- */

  it('S04 DNS rebinding: una web maliciosa que apunta su dominio a este equipo recibe 421 en todo', async () => {
    for (const url of ['/api/auth/me', '/', '/api/health', '/api/public/abc']) {
      const r = await hostReq('evil.example', url)
      assert.equal(r.status, 421, url)
    }
    // The attack that mattered: starting "Sign in with Google" on the victim's own device.
    const g = await hostReq('evil.example:8080', '/api/google-local/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"flow":"login"}' })
    assert.equal(g.status, 421)
    assert.match(g.body, /UNKNOWN_HOST/)
    // Same through a trusted proxy that passes the browser's host name along.
    assert.equal((await hostReq('127.0.0.1', '/api/auth/me', { headers: { 'x-forwarded-host': 'evil.example' } })).status, 421)
  })

  it('S05 Los nombres legítimos siguen funcionando: localhost, IPs, el nombre del equipo, PUBLIC_URL y ALLOWED_HOSTS', async () => {
    const names = ['localhost', `localhost:${port}`, 'confluo.localhost', '127.0.0.1', '[::1]:8080', '192.168.1.40:8080', 'drive.example.org',
      'DRIVE.EXAMPLE.ORG.', 'files.example.net', 'nas.lan.example', os.hostname()]
    for (const name of names) assert.equal((await hostReq(name, '/api/health')).status, 200, name)
    for (const bad of ['lan.example', 'evil.lan.example.attacker.com', 'drive.example.org.evil.com', 'localhost.evil.com', 'a b', '']) {
      assert.ok([400, 421].includes((await hostReq(bad, '/api/health')).status), JSON.stringify(bad))
    }
    // "*" switches the check off (for unusual setups), and back on.
    process.env.ALLOWED_HOSTS = '*'
    loadAllowedHosts()
    assert.equal((await hostReq('evil.example', '/api/health')).status, 200)
    process.env.ALLOWED_HOSTS = 'files.example.net, *.lan.example'
    loadAllowedHosts()
    assert.equal((await hostReq('evil.example', '/api/health')).status, 421)
  })

  it('S06 "Este mismo equipo" exige conexión local, nombre local y que no pase por ningún proxy', async () => {
    const onDevice = async (host: string, headers: Record<string, string> = {}) => JSON.parse((await hostReq(host, '/api/auth/me', { headers })).body).server.onDevice
    assert.equal(await onDevice(`localhost:${port}`), true)
    assert.equal(await onDevice('127.0.0.1'), true)
    // An allowed but non-local name (e.g. through ALLOWED_HOSTS * after rebinding) is not "this device".
    assert.equal(await onDevice('files.example.net'), false)
    for (const h of ['x-real-ip', 'via', 'forwarded', 'x-forwarded-proto', 'cf-connecting-ip']) {
      assert.equal(await onDevice('localhost', { [h]: h === 'forwarded' ? 'for=203.0.113.1' : '1.1.1.1' }), false, h)
    }
    // nginx's bare "proxy_pass" speaks HTTP/1.0 without forwarding headers: still not "this device".
    const raw = await http10('/api/auth/me', 'localhost')
    assert.match(raw, /"onDevice":false/)
  })

  /* ---------------- Borrowed sessions: sensitive actions need a recent sign-in ---------------- */

  it('S07 Con una sesión antigua (p. ej. un navegador ajeno abierto) no se crean claves de API ni se toca la administración', async () => {
    assert.equal((await admin.req('POST', '/api/keys', { name: 'recién', scopes: ['files:read'] })).status, 201)
    ageSession(adminId)
    const tarde = one<{ id: string }>('SELECT id FROM users WHERE email = ?', ['tarde@example.com'])!.id
    for (const [method, url, body] of [
      ['POST', '/api/keys', { name: 'persistencia', scopes: ['files:read', 'files:write'] }],
      ['POST', '/api/auth/2fa/setup', {}],
      ['POST', '/api/admin/backup', {}],
      ['PATCH', `/api/admin/users/${tarde}`, { role: 'admin' }],
      ['DELETE', `/api/admin/users/${tarde}`, undefined],
      ['PUT', '/api/admin/google', { clientId: 'atacante', clientSecret: 'x' }],
      ['GET', '/api/auth/recent', undefined],
    ] as const) {
      const r = await admin.req(method, url, body)
      assert.equal(r.status, 403, `${method} ${url}`)
      assert.equal(r.data.code, 'REAUTH_REQUIRED')
    }
    assert.equal(one<{ role: string }>('SELECT role FROM users WHERE id = ?', [tarde])!.role, 'user')
    assert.equal(one<{ c: number }>(`SELECT COUNT(*) c FROM api_keys WHERE name = 'persistencia'`)!.c, 0)
  })

  it('S08 Confirmar con la contraseña reabre esas acciones; las contraseñas equivocadas se limitan', async () => {
    const wrong = await admin.req('POST', '/api/auth/reauth', { password: 'no-es-esta-1' })
    assert.equal(wrong.status, 400)
    assert.equal(wrong.data.code, 'INVALID_CREDENTIALS')
    assert.equal((await admin.req('POST', '/api/auth/reauth', { password: PASS })).status, 200)
    assert.equal((await admin.req('GET', '/api/auth/recent')).status, 200)
    assert.equal((await admin.req('POST', '/api/keys', { name: 'confirmada', scopes: ['files:read'] })).status, 201)
    // Backup: one-time link, only for whoever asked.
    const t = await admin.req('POST', '/api/admin/backup')
    assert.match(t.data.url, /^\/api\/admin\/backup\/[\w-]{20,}$/)
    assert.equal((await new Client().req('GET', t.data.url)).status, 401)
    const dl = await admin.req('GET', t.data.url)
    assert.equal(dl.status, 200)
    assert.equal(dl.data.subarray(0, 15).toString(), 'SQLite format 3')
    assert.equal((await admin.req('GET', t.data.url)).status, 404, 'the link works once')
    // Guessing the password from a stolen session: 5 tries, then locked.
    ageSession(adminId)
    for (let i = 0; i < 5; i++) await admin.req('POST', '/api/auth/reauth', { password: `adivina-${i}-xx` })
    assert.equal((await admin.req('POST', '/api/auth/reauth', { password: PASS })).status, 429)
  })

  it('S09 Una cuenta sin contraseña (solo Google) no puede recibir una contraseña desde una sesión antigua', async () => {
    const c = new Client()
    await c.req('POST', '/api/auth/register', { name: 'Gina', email: 'gina@example.com', password: PASS })
    run(`UPDATE users SET status = 'active' WHERE email = 'gina@example.com'`)
    await c.req('POST', '/api/auth/login', { email: 'gina@example.com', password: PASS })
    const id = (await c.req('GET', '/api/auth/me')).data.user.id
    run('UPDATE users SET password_hash = NULL WHERE id = ?', [id])
    ageSession(id)
    const r = await c.req('POST', '/api/auth/password', { next: 'Contraseña-Plantada-99' })
    assert.equal(r.status, 403)
    assert.equal(r.data.code, 'REAUTH_REQUIRED')
    assert.equal(one<{ password_hash: string | null }>('SELECT password_hash FROM users WHERE id = ?', [id])!.password_hash, null)
    // Nothing to type for such an account: the app offers Google or signing in again.
    const me = (await c.req('GET', '/api/auth/me')).data.user
    assert.deepEqual([me.hasPassword, me.twoFactor], [false, false])
    assert.equal((await c.req('POST', '/api/auth/reauth', { password: PASS })).status, 400)
  })

  it('S10 Enlazar otra cuenta de Google (que luego sirve para entrar) también pide una sesión reciente', { skip: skipRclone }, async () => {
    const g = new Client()
    // New accounts wait for approval on this server: the administrator approves, then the person enters.
    assert.equal((await google(g, 1, 'login')).data.error, 'pending')
    run(`UPDATE users SET status = 'active' WHERE email = 'persona1@gmail.com'`)
    assert.equal((await google(g, 1, 'login')).data.status, 'done')
    const id = (await g.req('GET', '/api/auth/me')).data.user.id
    ageSession(id)
    const blocked = await g.req('POST', '/api/google-local/start', { flow: 'connect' })
    assert.equal(blocked.status, 403)
    assert.equal(blocked.data.code, 'REAUTH_REQUIRED')
    // Confirming with a different Google account does not count…
    const other = await google(g, 2, 'reauth')
    assert.equal(other.data.status, 'error')
    assert.equal(other.data.error, 'reauth_other_account')
    assert.equal((await g.req('GET', '/api/auth/recent')).status, 403)
    // …confirming with one's own does, and then the new account can be linked.
    assert.equal((await google(g, 1, 'reauth')).data.status, 'done')
    assert.equal((await google(g, 3, 'connect')).data.status, 'done')
    // With Google OAuth, the old session is sent back to confirm before going to Google at all.
    process.env.GOOGLE_CLIENT_ID = 'cid'
    process.env.GOOGLE_CLIENT_SECRET = 'secret'
    try {
      ageSession(id)
      const r = await g.req('GET', '/api/oauth/google/start?flow=connect')
      assert.equal(r.headers.get('location'), '/storage?error=reauth')
    } finally {
      delete process.env.GOOGLE_CLIENT_ID
      delete process.env.GOOGLE_CLIENT_SECRET
    }
  })

  /* ---------------- Guessing from many addresses ---------------- */

  it('S11 IPv6: cambiar de dirección dentro de la misma red /64 no da intentos nuevos', async () => {
    assert.equal(clientKey('2001:db8:1:2::1'), clientKey('2001:0db8:0001:0002:ffff:ffff:ffff:fffe'))
    assert.equal(clientKey('::ffff:203.0.113.5'), '203.0.113.5')
    assert.notEqual(clientKey('2001:db8:1:2::1'), clientKey('2001:db8:1:3::1'))
    let last = 0
    for (let i = 1; i <= 6; i++) {
      last = (await remote(`2001:db8:1:2::${i.toString(16)}`).req('POST', '/api/auth/login', { email: 'duena@example.com', password: `mala-${i}-xxxx` })).status
    }
    assert.equal(last, 429)
  })

  it('S12 Una botnet (cada intento desde una IP distinta) choca con el tope por cuenta', async () => {
    const c = new Client()
    await c.req('POST', '/api/auth/register', { name: 'Objetivo', email: 'objetivo@example.com', password: PASS })
    run(`UPDATE users SET status = 'active' WHERE email = 'objetivo@example.com'`)
    for (let i = 0; i < 30; i++) {
      const r = await remote(`198.18.${i}.1`).req('POST', '/api/auth/login', { email: 'objetivo@example.com', password: `botnet-${i}-xxxx` })
      assert.equal(r.status, 401)
    }
    // Even the right password waits now (from any address)…
    assert.equal((await remote('198.18.200.1').req('POST', '/api/auth/login', { email: 'objetivo@example.com', password: PASS })).status, 429)
    // …but only for that account, and unknown emails get the very same answers (no account discovery).
    for (let i = 0; i < 30; i++) await remote(`198.19.${i}.1`).req('POST', '/api/auth/login', { email: 'nadie@example.com', password: `botnet-${i}-xxxx` })
    assert.equal((await remote('198.19.200.1').req('POST', '/api/auth/login', { email: 'nadie@example.com', password: PASS })).status, 429)
    const ok = await remote('198.18.201.1').req('POST', '/api/auth/login', { email: 'tarde@example.com', password: PASS })
    assert.notEqual(ok.status, 429)
  })

  it('S13 Enlaces con contraseña: mínimo 8 caracteres y tope de intentos por enlace aunque cambie la IP', async () => {
    await admin.req('POST', '/api/auth/reauth', { password: PASS }).catch(() => undefined)
    const up = await admin.upload('secreto.txt', 'contenido secreto')
    assert.equal((await admin.req('POST', '/api/shares', { targetType: 'file', targetId: up.data.id, password: '1234' })).status, 400)
    const s = await admin.req('POST', '/api/shares', { targetType: 'file', targetId: up.data.id, password: 'clave-del-enlace' })
    assert.equal(s.status, 201)
    for (let i = 0; i < 30; i++) {
      const r = await remote(`100.64.${i}.9`).req('POST', `/api/public/${s.data.token}/unlock`, { password: `prueba-${i}` })
      assert.equal(r.status, 401)
    }
    const right = await remote('100.64.250.9').req('POST', `/api/public/${s.data.token}/unlock`, { password: 'clave-del-enlace' })
    assert.equal(right.status, 429)
  })

  it('S14 Invitaciones: no sirven para recorrer el directorio de usuarios a toda velocidad', async () => {
    const up = await admin.upload('inv.txt', 'x')
    let status = 0
    for (let i = 0; i < 31; i++) status = (await admin.req('POST', '/api/invites', { email: `quien${i}@example.com`, targetType: 'file', targetId: up.data.id })).status
    assert.equal(status, 429)
  })

  /* ---------------- Downloads disguised as previews ---------------- */

  it('S15 Solo se muestran en el navegador tipos inofensivos; lo demás se descarga como archivo opaco', async () => {
    for (const [name, type] of [['hoja.xsl', 'text/xsl'], ['dibujo.svg', 'image/svg+xml'], ['pagina.xhtml', 'application/xhtml+xml'], ['raro.bin', 'image/x-cosa']]) {
      const up = await admin.upload(name, '<x:script xmlns:x="http://www.w3.org/1999/xhtml">alert(1)</x:script>', type)
      const r = await admin.req('GET', `/api/files/${up.data.id}/content`)
      assert.equal(r.headers.get('content-type'), 'application/octet-stream', name)
      assert.match(String(r.headers.get('content-disposition')), /^attachment/, name)
    }
    const png = await admin.upload('foto.png', 'png', 'image/png')
    const r = await admin.req('GET', `/api/files/${png.data.id}/content`)
    assert.equal(r.headers.get('content-type'), 'image/png')
    assert.match(String(r.headers.get('content-disposition')), /^inline/)
  })

  it('S16 Un enlace "sin descarga" no entrega por la vista previa un tipo que el navegador no muestra', async () => {
    const up = await admin.upload('datos.bin', 'datos privados', 'image/x-cosa')
    const s = await admin.req('POST', '/api/shares', { targetType: 'file', targetId: up.data.id, allowDownload: false })
    const r = await new Client().req('GET', `/api/public/${s.data.token}/content`)
    assert.equal(r.status, 403)
    assert.notEqual(r.data.toString(), 'datos privados')
  })

  /* ---------------- Denial of service ---------------- */

  it('S17 rclone: nunca hay más procesos a la vez que el límite; la cola es limitada y caduca', async () => {
    const who = (key: string) => ({ key, anonymous: false })
    const gate = new Gate(2, 1, 150)
    const a = await gate.enter(who('a'))
    const b = await gate.enter(who('b'))
    assert.equal(gate.running, 2)
    let cEntered = false
    const c = gate.enter(who('c')).then((rel) => { cEntered = true; return rel })
    await assert.rejects(gate.enter(who('d')), RcloneBusyError) // line full
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(cEntered, false)
    a()
    a() // releasing twice must not free two slots
    const relC = await c
    assert.equal(cEntered, true)
    assert.equal(gate.running, 2)
    const d = gate.enter(who('d'))
    await assert.rejects(d, RcloneBusyError) // waited too long
    b(); relC()
    assert.equal(gate.running, 0)
  })

  it('S18 Un servidor WebDAV hostil no puede congelar ni llenar la memoria de Confluo', async () => {
    // 1) Crafted XML that made the old parser take minutes (quadratic backtracking).
    const t = Date.now()
    tag('<d:href>x'.repeat(300_000), 'href')
    tag('<href '.repeat(500_000), 'href')
    assert.ok(Date.now() - t < 1000, `parser took ${Date.now() - t} ms`)
    assert.equal(tag('<d:prop><d:getcontentlength>42</d:getcontentlength></d:prop>', 'getcontentlength'), '42')
    // 2) An endless answer to a folder listing.
    const hostile = http.createServer((req, res) => {
      if (req.method === 'MKCOL') { res.writeHead(405); return res.end() }
      res.writeHead(207, { 'content-type': 'application/xml' })
      const chunk = Buffer.alloc(1024 * 1024, '<d:response><d:href>a</d:href></d:response>')
      let sent = 0
      const pump = () => { while (sent < 40 && res.write(chunk)) sent++; if (sent >= 40) res.end(); else res.once('drain', () => { sent++; pump() }) }
      pump()
    })
    hostile.listen(0, '127.0.0.1')
    await new Promise((r) => hostile.once('listening', r))
    try {
      const driver = new WebDavDriver({ url: `http://127.0.0.1:${(hostile.address() as AddressInfo).port}/dav`, username: 'u', password: 'p', guard: false })
      await assert.rejects(driver.list(), /too much data/)
    } finally {
      hostile.closeAllConnections()
      hostile.close()
    }
  })

  it('S19 Google Drive (rclone): la carpeta interna "Confluo" no se puede explorar, importar ni mandar a la papelera', async () => {
    const d = new RDriveDriver({ token: '{}' })
    for (const id of ['p:Confluo', 'p:Confluo/abc-confluo.bin', 'p:Confluo/', 'p:Confluo//x']) {
      await assert.rejects(d.item(id), /Invalid Google Drive id/, id)
      await assert.rejects(d.trash(id), /Invalid Google Drive id/, id)
    }
    await assert.rejects(d.browse('p:Confluo'), /Invalid Google Drive id/)
  })

  /* ---------------- Other hardening ---------------- */

  it('S20 SSRF: direcciones IPv6 que esconden una IPv4 interna también se bloquean', () => {
    for (const ip of ['::7f00:1', '::127.0.0.1', '2002:7f00:1::1', '2002:a00:1::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', 'fec0::1', '64:ff9b:1::a00:1']) {
      assert.equal(isPrivateAddress(ip), true, ip)
    }
    for (const ip of ['2606:4700:4700::1111', '2001:4860:4860::8888', '1.1.1.1']) assert.equal(isPrivateAddress(ip), false, ip)
  })

  it('S21 Contraseñas: hash scrypt más costoso (recomendación OWASP) y los antiguos se actualizan al entrar', async () => {
    const stored = one<{ password_hash: string }>(`SELECT password_hash FROM users WHERE email = 'duena@example.com'`)!.password_hash
    assert.match(stored, /^scrypt2\$/)
    // An account still carrying a hash from before this version…
    const salt = crypto.randomBytes(16)
    const legacy = `scrypt$${salt.toString('base64')}$${crypto.scryptSync('Vieja-Clave-2024', salt, 64, { N: 16384, r: 8, p: 1 }).toString('base64')}`
    const c = new Client()
    await c.req('POST', '/api/auth/register', { name: 'Vieja', email: 'vieja@example.com', password: PASS })
    run(`UPDATE users SET status = 'active', password_hash = ? WHERE email = 'vieja@example.com'`, [legacy])
    assert.equal((await c.req('POST', '/api/auth/login', { email: 'vieja@example.com', password: 'Vieja-Clave-2024' })).status, 200)
    assert.match(one<{ password_hash: string }>(`SELECT password_hash FROM users WHERE email = 'vieja@example.com'`)!.password_hash, /^scrypt2\$/)
    assert.equal((await new Client().req('POST', '/api/auth/login', { email: 'vieja@example.com', password: 'Vieja-Clave-2024' })).status, 200)
  })

  it('S22 La versión exacta solo se muestra a quien ha iniciado sesión', async () => {
    assert.equal((await new Client().req('GET', '/api/auth/me')).data.server.version, undefined)
    assert.match((await admin.req('GET', '/api/auth/me')).data.server.version, /^\d+\.\d+\.\d+/)
  })

  it('S23 API pública: "%" y "_" en la búsqueda son texto, no comodines', async () => {
    await admin.req('POST', '/api/auth/reauth', { password: PASS }).catch(() => undefined)
    run('UPDATE sessions SET auth_at = ? WHERE user_id = ?', [new Date().toISOString(), adminId])
    const key = (await admin.req('POST', '/api/keys', { name: 'buscar', scopes: ['files:read'] })).data.key
    const auth = { authorization: `Bearer ${key}` }
    const all = (await new Client().req('GET', '/api/v1/files?q=%25', undefined, auth)).data.files
    assert.equal(all.length, 0)
    await admin.upload('100%_real.txt', 'x')
    assert.equal((await new Client().req('GET', '/api/v1/files?q=%25_', undefined, auth)).data.files.length, 1)
  })

  it('S24 TRUST_PROXY: vacío arranca con el valor seguro, "1" son saltos y un valor erróneo no se ignora en silencio', async () => {
    const { parseTrustProxy } = await import('../src/config.js')
    const express = (await import('express')).default
    // Copying .env.example leaves "TRUST_PROXY=" empty: the server must start, trusting only this machine.
    assert.equal(parseTrustProxy(''), 'loopback')
    assert.equal(parseTrustProxy(undefined), 'loopback')
    assert.equal(parseTrustProxy('1'), 1) // Express alone would read "1" as the address 0.0.0.1
    assert.equal(parseTrustProxy('false'), false)
    assert.equal(parseTrustProxy(' Loopback , 10.0.0.0/8, fd00::/8 '), 'loopback,10.0.0.0/8,fd00::/8')
    for (const bad of ['lopback', 'proxy.lan', '10.0.0.0/8/1', '*']) assert.throws(() => parseTrustProxy(bad), /TRUST_PROXY/)
    for (const raw of ['', '1', 'false', 'loopback, 10.0.0.0/8', '192.168.1.0/255.255.255.0']) {
      const app = express()
      app.set('trust proxy', parseTrustProxy(raw))
      const trusts = app.get('trust proxy fn') as (addr: string, i: number) => boolean
      if (raw === 'false') assert.equal(trusts('127.0.0.1', 0), false)
      else assert.equal(trusts('127.0.0.1', 0) || trusts('10.1.2.3', 0) || trusts('192.168.1.7', 0), true, raw)
    }
  })

  it('S25 rclone: una sola persona, o los visitantes de enlaces públicos, no pueden ocupar todas las plazas', async () => {
    const tick = () => new Promise((r) => setTimeout(r, 20))
    const me = { key: 'u:yo', anonymous: false }
    const gate = new Gate(6, 50, 5000)
    assert.equal(gate.perActor, 3)
    assert.equal(gate.anonymousMax, 2)
    const mine = [await gate.enter(me), await gate.enter(me), await gate.enter(me)]
    let fourth = false
    const p4 = gate.enter(me).then((r) => { fourth = true; return r })
    await tick()
    assert.equal(fourth, false, 'a fourth slot for the same person has to wait')
    // Someone else asks later but goes first: there are free slots and they are within their share.
    const other = await gate.enter({ key: 'u:otra', anonymous: false })
    // Visitors of public links share a third of the slots, whatever address each one uses.
    const v1 = await gate.enter({ key: 'ip:198.51.100.1', anonymous: true })
    let v2in = false
    const v2 = gate.enter({ key: 'ip:198.51.100.2', anonymous: true }).then((r) => { v2in = true; return r })
    await tick()
    assert.equal(v2in, true)
    let v3in = false
    const v3 = gate.enter({ key: 'ip:203.0.113.9', anonymous: true }).then((r) => { v3in = true; return r })
    await tick()
    assert.equal(v3in, false)
    assert.equal(gate.running, 6)
    // A free slot goes to the oldest waiter within their share.
    mine[0]()
    const r4 = await p4
    assert.equal(fourth, true)
    assert.equal(v3in, false)
    ;(await v2)()
    const r3 = await v3
    assert.equal(v3in, true)
    // Nobody can fill the waiting line on their own.
    const small = new Gate(1, 4, 5000)
    const hold = await small.enter(me)
    const queued = [small.enter(me), small.enter(me)]
    await assert.rejects(small.enter(me), RcloneBusyError)
    const theirs = small.enter({ key: 'u:otra', anonymous: false })
    hold()
    ;(await queued[0])()
    ;(await queued[1])()
    ;(await theirs)()
    for (const release of [mine[1], mine[2], r4, other, v1, r3]) release()
    assert.equal(gate.running, 0)
    assert.equal(small.running, 0)
  })

  it('S26 Cerrar a medias una descarga de Google Drive (vídeo, descarga o ZIP) termina rclone y libera su plaza', { skip: skipRclone }, async () => {
    const g = new Client()
    assert.equal((await google(g, 60, 'login')).data.error, 'pending')
    run(`UPDATE users SET status = 'active' WHERE email = 'persona60@gmail.com'`)
    assert.equal((await google(g, 60, 'login')).data.status, 'done')
    // 16 MB in Google Drive, encrypted (the default): more than any buffer between rclone and the browser.
    const up = await g.req('POST', '/api/uploads', new Uint8Array(crypto.randomBytes(16 * 1024 * 1024)), { 'x-file-name': 'pelicula.mp4', 'content-type': 'video/mp4' })
    assert.equal(up.status, 201)
    const cookie = [...g.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    const zip = (await g.req('POST', '/api/zip', { fileIds: [up.data.id] })).data.url
    const cases: [string, Record<string, string>][] = [
      [`/api/files/${up.data.id}/content`, { range: 'bytes=0-' }], // a video tab that is closed
      [`/api/files/${up.data.id}/download`, {}], // a download that is cancelled
      [zip, {}], // a ZIP that is cancelled
    ]
    for (const [url, extra] of cases) {
      await new Promise<void>((resolve, reject) => {
        const r = http.get({ host: '127.0.0.1', port, path: url, headers: { cookie, ...extra } }, (res) => {
          if (res.statusCode! >= 300) return reject(new Error(`${url}: ${res.statusCode}`))
          res.once('data', () => { r.destroy(); resolve() })
        })
        r.on('error', () => undefined)
      })
      for (let i = 0; i < 100 && downloadGate.running > 0; i++) await new Promise((r) => setTimeout(r, 50))
      assert.equal(downloadGate.running, 0, `${url} left rclone running`)
    }
  })

  it('S27 Mover un archivo entre dos cuentas de Google no se bloquea aunque las descargas estén casi llenas', { skip: skipRclone }, async () => {
    const g = new Client()
    assert.equal((await google(g, 61, 'login')).data.error, 'pending')
    run(`UPDATE users SET status = 'active' WHERE email = 'persona61@gmail.com'`)
    assert.equal((await google(g, 61, 'login')).data.status, 'done')
    assert.equal((await google(g, 62, 'connect')).data.status, 'done')
    const original = crypto.randomBytes(256 * 1024)
    const up = await g.req('POST', '/api/uploads', new Uint8Array(original), { 'x-file-name': 'informe.pdf', 'content-type': 'application/pdf' })
    assert.equal(up.status, 201)
    const target = (await g.req('GET', '/api/accounts')).data.find((a: any) => a.provider === up.data.provider && a.id !== up.data.accountId)
    // Other people hold every download slot but one. The move needs a download and an upload at once:
    // with a single pool for both it would wait for itself until it gave up.
    const held = await Promise.all(Array.from({ length: downloadGate.max - 1 }, (_, i) => downloadGate.enter({ key: `u:otro-${i}`, anonymous: false })))
    try {
      const moved = await g.req('POST', `/api/files/${up.data.id}/transfer`, { accountId: target.id })
      assert.equal(moved.status, 200)
      assert.equal(moved.data.accountId, target.id)
    } finally {
      for (const release of held) release()
    }
    const back = await g.req('GET', `/api/files/${up.data.id}/download`)
    assert.equal(Buffer.compare(back.data, original), 0)
    // A copy or an import that fails closes its source instead of leaving it open.
    const source = new Readable({ read() {} })
    await assert.rejects(storeFile({ ownerId: adminId, actorId: adminId, stream: source, name: 'x.bin', mime: 'application/octet-stream', sizeHint: 10, folderId: null, accountId: 'no-existe', abortOnError: true }))
    assert.equal(source.destroyed, true)
  })
})
