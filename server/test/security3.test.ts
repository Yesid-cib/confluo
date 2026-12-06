/**
 * Security round 3: defence in depth. Encryption, approval, 2FA, share cookies, DNS rebinding.
 * Uses the default registration mode ("approval").
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { AddressInfo } from 'node:net'

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'confluo-sec3-'))
process.env.DATA_DIR = dataDir
process.env.CONFLUO_DB = ':memory:'
process.env.MAX_UPLOAD_BYTES = String(4 * 1024 * 1024)
delete process.env.REGISTRATION

const { migrate, run, one } = await import('../src/db.js')
const { createApp } = await import('../src/app.js')
const { totpAt, currentStep } = await import('../src/lib/totp.js')
const { guardedLookup } = await import('../src/lib/netguard.js')
const { driverFromSecret } = await import('../src/drivers/index.js')

let base = ''
let server: http.Server

class Client {
  cookies = new Map<string, string>()
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { 'x-confluo': '1', ...headers }
    if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    let payload: any = body
    if (body !== undefined && !(body instanceof Uint8Array)) { h['content-type'] = 'application/json'; payload = JSON.stringify(body) }
    const res = await fetch(base + url, { method, headers: h, body: payload, redirect: 'manual' })
    const setCookies = res.headers.getSetCookie()
    for (const c of setCookies) {
      const [kv] = c.split(';')
      const i = kv.indexOf('=')
      if (/expires=Thu, 01 Jan 1970/i.test(c)) this.cookies.delete(kv.slice(0, i)); else this.cookies.set(kv.slice(0, i), kv.slice(i + 1))
    }
    const type = res.headers.get('content-type') ?? ''
    const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer())
    return { status: res.status, data: data as any, headers: res.headers, setCookies }
  }
  upload(name: string, content: Buffer | string, query = '') {
    return this.req('POST', `/api/uploads${query}`, new Uint8Array(Buffer.from(content)), { 'x-file-name': encodeURIComponent(name) })
  }
  async me() { return (await this.req('GET', '/api/auth/me')).data.user }
}

const admin = new Client()
let volume = ''
const PASS = 'Horizonte-Azul-2026'

before(async () => {
  migrate()
  server = createApp().listen(0)
  await new Promise((r) => server.once('listening', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  assert.equal((await admin.req('POST', '/api/auth/register', { name: 'Admin', email: 'admin@example.com', password: PASS })).status, 201)
  volume = (await admin.req('POST', '/api/accounts/local', { label: 'Disco', quotaGb: 1 })).data.id
})
after(() => server.close())

const storedObject = (fileId: string) => {
  const f = one<any>('SELECT object_key FROM files WHERE id = ?', [fileId])
  return path.join(dataDir, 'volumes', volume, f.object_key)
}

describe('Seguridad · ronda 3', () => {
  const plain = crypto.randomBytes(200_000) // ~3 encrypted records
  const marker = Buffer.from('DATOS-PRIVADOS-'.repeat(20))
  let fileId = ''

  it('T01 Cifrado: el proveedor solo guarda datos cifrados y la descarga devuelve el original exacto', async () => {
    const body = Buffer.concat([marker, plain])
    const up = await admin.upload('informe.bin', body, `?accountId=${volume}`)
    assert.equal(up.status, 201)
    fileId = up.data.id
    assert.equal(up.data.encrypted, true)
    const raw = fs.readFileSync(storedObject(fileId))
    assert.ok(!raw.includes(marker.subarray(0, 40)), 'el texto original aparece en el disco del proveedor')
    assert.ok(raw.length > body.length)
    const dl = await admin.req('GET', `/api/files/${fileId}/content?download=1`)
    assert.ok(Buffer.compare(dl.data, body) === 0, 'la descarga no coincide con lo subido')
  })

  it('T02 Cifrado: los rangos (vídeo, reanudar descargas) se descifran correctamente', async () => {
    const body = Buffer.concat([marker, plain])
    for (const [s, e] of [[0, 0], [65535, 65537], [65536 * 2 - 3, body.length - 1], [1000, 140000], [body.length - 1, body.length - 1]]) {
      const r = await admin.req('GET', `/api/files/${fileId}/content`, undefined, { range: `bytes=${s}-${e}` })
      assert.equal(r.status, 206)
      assert.ok(Buffer.compare(r.data, body.subarray(s, e + 1)) === 0, `rango ${s}-${e}`)
    }
    const empty = await admin.upload('vacio.txt', '', `?accountId=${volume}`)
    assert.equal((await admin.req('GET', `/api/files/${empty.data.id}/content`)).data.length, 0)
  })

  it('T03 Integridad: un archivo manipulado o truncado en el proveedor no se entrega', async () => {
    const up = await admin.upload('contrato.txt', Buffer.concat([marker, plain]), `?accountId=${volume}`)
    const p = storedObject(up.data.id)
    const raw = fs.readFileSync(p)
    raw[100] ^= 0xff
    fs.writeFileSync(p, raw)
    // The first record fails authentication: the response is aborted before any plaintext is sent.
    const r = await admin.req('GET', `/api/files/${up.data.id}/content`).then((x) => x.data as Buffer).catch((e: Error) => e)
    assert.ok(r instanceof Error || r.length === 0, `se entregó contenido manipulado (${r instanceof Error ? '' : r.length} bytes)`)
    raw[100] ^= 0xff
    fs.writeFileSync(p, raw.subarray(0, raw.length - 70000))
    const t = await admin.req('GET', `/api/files/${up.data.id}/content`).then((x) => x.data as Buffer).catch((e: Error) => e)
    assert.ok(t instanceof Error, 'se entregó un archivo truncado como si estuviera completo')
  })

  it('T04 Registro: las cuentas nuevas esperan aprobación y no reciben sesión ni invitaciones', async () => {
    const eve = new Client()
    const r = await eve.req('POST', '/api/auth/register', { name: 'Eve', email: 'eve@example.com', password: PASS })
    assert.equal(r.status, 202)
    assert.equal(await eve.me(), null)
    const login = await eve.req('POST', '/api/auth/login', { email: 'eve@example.com', password: PASS })
    assert.equal(login.data.code, 'ACCOUNT_PENDING')
    const f = await admin.req('POST', '/api/folders', { name: 'Privada' })
    assert.equal((await admin.req('POST', '/api/invites', { email: 'eve@example.com', targetType: 'folder', targetId: f.data.id })).status, 404)
    const id = (await admin.req('GET', '/api/admin/users')).data.find((u: any) => u.email === 'eve@example.com').id
    await admin.req('PATCH', `/api/admin/users/${id}`, { status: 'active' })
    assert.equal((await eve.req('POST', '/api/auth/login', { email: 'eve@example.com', password: PASS })).status, 200)
    assert.ok(await eve.me())
    // Disabling signs her out everywhere and kills her API keys.
    const key = (await eve.req('POST', '/api/keys', { name: 'k', scopes: ['files:read'] })).data.key
    await admin.req('PATCH', `/api/admin/users/${id}`, { status: 'disabled' })
    assert.equal(await eve.me(), null)
    const api = await fetch(`${base}/api/v1/files`, { headers: { authorization: `Bearer ${key}` } })
    assert.equal(api.status, 401)
  })

  it('T05 Contraseñas débiles rechazadas', async () => {
    for (const password of ['corta1', 'password123', 'qwerty12345', 'aaaaaaaaaaaa', 'MariaLopez2026']) {
      const r = await new Client().req('POST', '/api/auth/register', { name: 'Maria Lopez', email: `maria${password.length}@example.com`, password })
      assert.equal(r.data.code, 'WEAK_PASSWORD', password)
    }
    assert.equal((await admin.req('POST', '/api/auth/password', { current: PASS, next: '1234567890' })).data.code, 'WEAK_PASSWORD')
  })

  it('T06 2FA: sin el código no hay sesión; los códigos no se reutilizan; recuperación de un solo uso', async () => {
    const setup = await admin.req('POST', '/api/auth/2fa/setup')
    const secret = setup.data.secret as string
    assert.match(setup.data.otpauth, /^otpauth:\/\/totp\//)
    assert.equal((await admin.req('POST', '/api/auth/2fa/enable', { code: '000000' })).status, 400)
    const en = await admin.req('POST', '/api/auth/2fa/enable', { code: totpAt(secret, currentStep()) })
    assert.equal(en.status, 200)
    const recovery: string[] = en.data.recoveryCodes
    assert.equal(recovery.length, 10)

    const c = new Client()
    const step1 = await c.req('POST', '/api/auth/login', { email: 'admin@example.com', password: PASS })
    assert.equal(step1.data.mfa, true)
    assert.equal(await c.me(), null, 'la contraseña sola ya dio una sesión')
    assert.equal((await c.req('POST', '/api/auth/2fa/verify', { code: '123456' })).status, 401)
    // The code used to enable 2FA cannot be replayed; the next step's code works.
    const next = totpAt(secret, currentStep() + 1)
    assert.equal((await c.req('POST', '/api/auth/2fa/verify', { code: next })).status, 200)
    assert.ok(await c.me())
    const c2 = new Client()
    await c2.req('POST', '/api/auth/login', { email: 'admin@example.com', password: PASS })
    assert.equal((await c2.req('POST', '/api/auth/2fa/verify', { code: next })).status, 401, 'código reutilizado')
    assert.equal((await c2.req('POST', '/api/auth/2fa/verify', { code: recovery[0] })).status, 200)
    const c3 = new Client()
    await c3.req('POST', '/api/auth/login', { email: 'admin@example.com', password: PASS })
    assert.equal((await c3.req('POST', '/api/auth/2fa/verify', { code: recovery[0] })).status, 401, 'código de recuperación reutilizado')
    // Without the ticket cookie from a correct password, the verify step is useless.
    assert.equal((await new Client().req('POST', '/api/auth/2fa/verify', { code: recovery[1] })).status, 401)
    // Brute force of the 6-digit code is capped.
    const c4 = new Client()
    await c4.req('POST', '/api/auth/login', { email: 'admin@example.com', password: PASS })
    let limited = false
    for (let i = 0; i < 10 && !limited; i++) limited = (await c4.req('POST', '/api/auth/2fa/verify', { code: String(100000 + i) })).status === 429
    assert.ok(limited)
  })

  it('T07 Enlaces con contraseña: la llave va en una cookie httpOnly, nunca en la URL ni accesible a scripts', async () => {
    const up = await admin.upload('nota.txt', 'secreto')
    const s = await admin.req('POST', '/api/shares', { targetType: 'file', targetId: up.data.id, password: 'clave-larga' })
    const anon = new Client()
    const u = await anon.req('POST', `/api/public/${s.data.token}/unlock`, { password: 'clave-larga' })
    assert.equal(u.data.key, undefined, 'la llave se devuelve al script')
    const cookie = u.setCookies.find((c) => c.startsWith('confluo_share='))!
    assert.match(cookie, /HttpOnly/i)
    assert.match(cookie, new RegExp(`Path=/api/public/${s.data.token}`))
    assert.equal((await anon.req('GET', `/api/public/${s.data.token}/content`)).status, 200)
    assert.equal((await new Client().req('GET', `/api/public/${s.data.token}/content?k=${encodeURIComponent(cookie.split(';')[0].split('=')[1])}`)).status, 401, 'la llave sigue funcionando en la URL')
  })

  it('T08 DNS rebinding: una cuenta de usuario nunca conecta con direcciones internas, aunque el DNS cambie', async () => {
    const err = await new Promise<NodeJS.ErrnoException | null>((r) => guardedLookup('localhost', {}, (e) => r(e)))
    assert.equal(err?.code, 'EPRIVATE')
    // A WebDAV account whose host now points to this very server (an "internal" service).
    const inner = http.createServer((_q, s) => { s.statusCode = 207; s.end('<d:multistatus xmlns:d="DAV:"/>') }).listen(0)
    await new Promise((r) => inner.once('listening', r))
    const url = `http://localhost:${(inner.address() as AddressInfo).port}/`
    const guarded = driverFromSecret('webdav', { url, username: 'a', password: 'b', guard: true })
    const blocked = await guarded.test().then(() => null, (e: any) => e)
    assert.ok(blocked, 'la cuenta protegida llegó al servicio interno')
    assert.match(`${blocked.message} ${blocked.cause?.message} ${blocked.cause?.code}`, /EPRIVATE|internal address/)
    // The same account owned by an administrator does reach it (proves the block is the guard, not the network).
    let hits = 0
    inner.on('request', () => hits++)
    const trusted = driverFromSecret('webdav', { url, username: 'a', password: 'b', guard: false })
    await trusted.test().catch(() => undefined)
    assert.ok(hits > 0)
    inner.close()
  })

  it('T09 Sesiones: caducidad absoluta aunque se usen a diario', async () => {
    const c = new Client()
    await c.req('POST', '/api/auth/register', { name: 'Zoe', email: 'zoe@example.com', password: PASS })
    const id = (await admin.req('GET', '/api/admin/users')).data.find((u: any) => u.email === 'zoe@example.com').id
    await admin.req('PATCH', `/api/admin/users/${id}`, { status: 'active' })
    await c.req('POST', '/api/auth/login', { email: 'zoe@example.com', password: PASS })
    assert.ok(await c.me())
    run(`UPDATE sessions SET created_at = ? WHERE user_id = ?`, [new Date(Date.now() - 91 * 86400_000).toISOString(), id])
    assert.equal(await c.me(), null)
  })

  it('T10 Cabeceras: otros sitios no pueden cargar archivos ni respuestas de la API', async () => {
    const r = await admin.req('GET', `/api/files/${fileId}/content`)
    assert.equal(r.headers.get('cross-origin-resource-policy'), 'same-origin')
  })
})
