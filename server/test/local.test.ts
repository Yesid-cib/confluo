/**
 * Local mode (the desktop app): Confluo opens without signing in. The launcher hands the browser a
 * one-time key that only this OS user can read; nobody else gets in, there is nothing to register,
 * and Google is only a storage connection, never a way in.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { AddressInfo } from 'node:net'

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'confluo-local-'))
process.env.DATA_DIR = dataDir
process.env.CONFLUO_DB = ':memory:'
process.env.LOCAL_MODE = '1'
process.env.HOST = '127.0.0.1'

const { config, parseLocalMode } = await import('../src/config.js')
const { migrate, one, run, all } = await import('../src/db.js')
const { createApp } = await import('../src/app.js')
const { initLocalMode, localOwnerId, peerUid } = await import('../src/lib/local.js')
const { sha256 } = await import('../src/lib/crypto.js')

const keyFile = path.join(dataDir, '.local-key')
const readKey = () => fs.readFileSync(keyFile, 'utf8').trim()
let base = ''
let port = 0
let server: http.Server

class Client {
  cookies = new Map<string, string>()
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { 'x-confluo': '1', ...headers }
    if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    if (body !== undefined) h['content-type'] = 'application/json'
    const res = await fetch(base + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' })
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';')
      const i = kv.indexOf('=')
      this.cookies.set(kv.slice(0, i), kv.slice(i + 1))
    }
    const type = res.headers.get('content-type') ?? ''
    return { status: res.status, data: (type.includes('json') ? await res.json() : await res.text()) as any }
  }
  open(key = readKey(), headers: Record<string, string> = {}) { return this.req('POST', '/api/auth/local', { key }, headers) }
}

function rawPost(hostHeader: string, url: string, body: unknown) {
  return new Promise<number>((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: url, method: 'POST', setHost: false, headers: { host: hostHeader, 'x-confluo': '1', 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode!)) })
    r.on('error', reject)
    r.end(JSON.stringify(body))
  })
}

before(async () => {
  migrate()
  initLocalMode()
  server = createApp().listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  port = (server.address() as AddressInfo).port
  base = `http://127.0.0.1:${port}`
})
after(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }) })

describe('modo local (sin iniciar sesión)', () => {
  it('L1. solo con una dirección que nadie más puede alcanzar (HOST de loopback)', () => {
    assert.equal(config.localMode, true)
    assert.equal(parseLocalMode('1', '127.0.0.1'), true)
    assert.equal(parseLocalMode('true', '::1'), true)
    assert.equal(parseLocalMode('1', 'localhost'), true)
    for (const host of ['0.0.0.0', '::', '192.168.1.20', 'confluo.example.com']) assert.equal(parseLocalMode('1', host), false, host)
    assert.equal(parseLocalMode(undefined, '127.0.0.1'), false)
    assert.equal(parseLocalMode('0', '127.0.0.1'), false)
  })

  it('L2. al arrancar crea el dueño (administrador, sin contraseña) y una clave privada de un solo uso', () => {
    const users = all<any>('SELECT * FROM users')
    assert.equal(users.length, 1)
    assert.equal(users[0].role, 'admin')
    assert.equal(users[0].status, 'active')
    assert.equal(users[0].password_hash, null)
    assert.match(readKey(), /^[A-Za-z0-9_-]{43}$/)
    if (process.platform !== 'win32') assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600)
    // Nadie tiene que crear la primera cuenta: no hay código de configuración.
    assert.equal(fs.existsSync(path.join(dataDir, '.setup-code')), false)
  })

  it('L3. sin la clave no se entra, y no hay registro ni inicio de sesión que probar', async () => {
    const c = new Client()
    const me = await c.req('GET', '/api/auth/me')
    assert.equal(me.data.user, null)
    assert.equal(me.data.server.local, true)
    assert.equal(me.data.server.registration, false)
    assert.equal(me.data.server.setup, false)
    assert.equal((await c.req('GET', '/api/storage/summary')).status, 401)
    assert.equal((await c.open('una-clave-inventada-0123456789abcdefghijk')).status, 403)
    for (const [method, url, body] of [
      ['POST', '/api/auth/register', { name: 'Ana García', email: 'ana@ejemplo.com', password: 'Paquete-de-prueba-2026' }],
      ['POST', '/api/auth/login', { email: 'ana@ejemplo.com', password: 'Paquete-de-prueba-2026' }],
      ['POST', '/api/auth/2fa/verify', { code: '123456' }],
    ] as const) {
      const r = await c.req(method, url, body)
      assert.equal(r.status, 403, url)
      assert.equal(r.data.code, 'LOCAL_MODE', url)
    }
    assert.equal(one<{ n: number }>('SELECT COUNT(*) n FROM users')!.n, 1)
  })

  it('L4. Google nunca sirve para entrar: solo conecta almacenamiento', async () => {
    const c = new Client()
    const g = await c.req('POST', '/api/google-local/start', { flow: 'login' })
    assert.equal(g.status, 403)
    assert.equal(g.data.code, 'LOCAL_MODE')
    const o = await c.req('GET', '/api/oauth/google/start?flow=login')
    assert.equal(o.status, 403)
    assert.equal(o.data.code, 'LOCAL_MODE')
  })

  it('L5. la clave solo vale desde este equipo, sin proxy y sin cabecera anti-CSRF no se acepta, y no se gasta', async () => {
    const key = readKey()
    const c = new Client()
    assert.equal((await c.open(key, { 'x-forwarded-for': '203.0.113.9' })).status, 403)
    assert.equal(await rawPost(`evil.example:${port}`, '/api/auth/local', { key }), 421)
    const noCsrf = await fetch(`${base}/api/auth/local`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) })
    assert.equal(noCsrf.status, 403)
    assert.equal(readKey(), key)
  })

  it('L6. con la clave entra el dueño; la clave se gasta y se escribe otra al momento', async () => {
    const key = readKey()
    const c = new Client()
    const r = await c.open(key)
    assert.equal(r.status, 200)
    const me = await c.req('GET', '/api/auth/me')
    assert.equal(me.data.user.id, localOwnerId())
    assert.equal(me.data.user.role, 'admin')
    assert.equal((await c.req('GET', '/api/storage/summary')).status, 200)
    // La misma clave ya no sirve (por ejemplo, la que quedó en el historial del navegador)...
    assert.equal((await new Client().open(key)).status, 403)
    // ...pero la nueva sí, y la siguiente vez que se abre Confluo funciona igual.
    assert.notEqual(readKey(), key)
    assert.equal((await new Client().open()).status, 200)
    const opened = all<any>(`SELECT meta FROM activity WHERE action = 'auth.login'`)
    assert.ok(opened.length >= 2 && opened.every((a) => JSON.parse(a.meta).via === 'local'))
  })

  it('L7. sin contraseñas que confirmar: las acciones delicadas no piden «confirma que eres tú»', async () => {
    const c = new Client()
    await c.open()
    run('UPDATE sessions SET auth_at = ?', [new Date(Date.now() - 3 * 3600_000).toISOString()])
    assert.equal((await c.req('GET', '/api/auth/recent')).status, 200)
  })

  it('L8. sesiones y claves de API de otras cuentas (de cuando se usaba con cuentas) no cuentan', async () => {
    run(`INSERT INTO users (id, name, email, password_hash, role, status, created_at) VALUES ('otra', 'Otra', 'otra@ejemplo.com', NULL, 'admin', 'active', ?)`, [new Date().toISOString()])
    run('INSERT INTO sessions (id, user_id, token_hash, user_agent, ip, expires_at, last_seen_at, created_at, auth_at) VALUES (?,?,?,?,?,?,?,?,?)', [
      's-otra', 'otra', sha256('token-de-otra'), 'test', '127.0.0.1', new Date(Date.now() + 86400_000).toISOString(), new Date().toISOString(), new Date().toISOString(), new Date().toISOString(),
    ])
    const c = new Client()
    c.cookies.set('confluo_session', 'token-de-otra')
    assert.equal((await c.req('GET', '/api/auth/me')).data.user, null)
    // Una clave de API de esa cuenta tampoco entra; una del dueño, sí.
    const addKey = (id: string, user: string, key: string) => run('INSERT INTO api_keys (id, user_id, name, prefix, key_hash, scopes, created_at) VALUES (?,?,?,?,?,?,?)', [
      id, user, 'prueba', key.slice(0, 8), sha256(key), JSON.stringify(['files:read']), new Date().toISOString(),
    ])
    addKey('k-otra', 'otra', 'cfl_clave-de-otra-cuenta')
    addKey('k-dueno', localOwnerId(), 'cfl_clave-del-dueno')
    const api = (key: string) => fetch(`${base}/api/v1/files`, { headers: { authorization: `Bearer ${key}` } })
    assert.equal((await api('cfl_clave-de-otra-cuenta')).status, 401)
    assert.equal((await api('cfl_clave-del-dueno')).status, 200)
    run(`DELETE FROM api_keys WHERE id IN ('k-otra', 'k-dueno')`)
    run(`DELETE FROM users WHERE id = 'otra'`)
  })

  it('L9. una instalación que ya tenía cuentas: el dueño es el administrador más antiguo, o la cuenta más antigua', () => {
    const t = (n: number) => new Date(Date.now() - n * 60_000).toISOString()
    run('DELETE FROM users')
    run(`INSERT INTO users (id, name, email, password_hash, role, status, created_at) VALUES ('admin1', 'Ana García', 'ana@ejemplo.com', NULL, 'admin', 'active', ?)`, [t(30)])
    run(`INSERT INTO users (id, name, email, password_hash, role, status, created_at) VALUES ('pend1', 'Otra cuenta', 'otra@ejemplo.com', NULL, 'user', 'pending', ?)`, [t(10)])
    assert.equal(localOwnerId(), 'admin1')
    run('DELETE FROM users')
    run(`INSERT INTO users (id, name, email, password_hash, role, status, created_at) VALUES ('pend2', 'Ana García', 'ana@ejemplo.com', NULL, 'user', 'pending', ?)`, [t(20)])
    assert.equal(localOwnerId(), 'pend2')
    assert.deepEqual({ ...one<object>('SELECT role, status FROM users WHERE id = ?', ['pend2']) }, { role: 'admin', status: 'active' })
  })

  it('L10. la clave solo se acepta de una conexión de este mismo usuario del sistema (Linux)', { skip: process.platform !== 'linux' && 'solo Linux tiene /proc/net/tcp' }, async () => {
    for (const host of ['127.0.0.1', '::1']) {
      const srv = net.createServer()
      try {
        await new Promise<void>((resolve, reject) => { srv.once('error', reject); srv.listen(0, host, () => resolve()) })
      } catch { continue } // sin IPv6 en este equipo
      const seen = new Promise<net.Socket>((resolve) => srv.once('connection', resolve))
      const client = net.connect((srv.address() as AddressInfo).port, host)
      const sock = await seen
      assert.equal(peerUid(sock), process.getuid!(), host)
      client.destroy()
      srv.close()
    }
  })

  // La última: deja bloqueado a este usuario del sistema durante 10 minutos.
  it('L11. tras 20 intentos fallidos, este usuario del sistema queda bloqueado un rato y la clave buena no se gasta', async () => {
    const key = readKey()
    for (let i = 0; i < 20; i++) assert.ok([403, 429].includes((await new Client().open('x'.repeat(43))).status))
    assert.equal((await new Client().open(key)).status, 429)
    assert.equal(readKey(), key)
  })
})
