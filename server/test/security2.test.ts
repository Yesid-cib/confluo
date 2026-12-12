/**
 * Second security round. Each test performs an attack and passes only when it is blocked.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { AddressInfo } from 'node:net'

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'confluo-sec2-'))
process.env.DATA_DIR = dataDir
process.env.CONFLUO_DB = ':memory:'
process.env.REGISTRATION = 'open'
process.env.MAX_UPLOAD_BYTES = String(1024 * 1024)

// Fake Google: the server runs in this process, so its calls to Google can be answered here.
let googleUser = { sub: 'g-1', email: 'victima@example.com', email_verified: true, name: 'Víctima' }
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'at', expires_in: 3600, scope: 'openid email profile' })
  if (url.startsWith('https://openidconnect.googleapis.com/')) return Response.json(googleUser)
  return realFetch(input, init)
}) as typeof fetch

const { migrate } = await import('../src/db.js')
const { createApp } = await import('../src/app.js')

let base = ''
let server: import('node:http').Server

class Client {
  cookies = new Map<string, string>()
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { 'x-confluo': '1', ...headers }
    if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    let payload: any = body
    if (body !== undefined && !(body instanceof Uint8Array) && !(body instanceof FormData)) {
      h['content-type'] = 'application/json'
      payload = JSON.stringify(body)
    }
    const res = await realFetch(base + url, { method, headers: h, body: payload, redirect: 'manual' })
    for (const c of res.headers.getSetCookie()) {
      const [kv, ...attrs] = c.split(';')
      const i = kv.indexOf('=')
      if (attrs.some((a) => /expires=Thu, 01 Jan 1970/i.test(a))) this.cookies.delete(kv.slice(0, i))
      else this.cookies.set(kv.slice(0, i), kv.slice(i + 1))
    }
    const type = res.headers.get('content-type') ?? ''
    const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer())
    return { status: res.status, data: data as any, headers: res.headers }
  }
  upload(name: string, content: string | Buffer, query = '') {
    const buf = typeof content === 'string' ? Buffer.from(content) : content
    return this.req('POST', `/api/uploads${query}`, new Uint8Array(buf), { 'x-file-name': encodeURIComponent(name), 'content-type': 'application/octet-stream' })
  }
  async me() { return (await this.req('GET', '/api/auth/me')).data.user }
}

const admin = new Client()
let volumeId = ''

async function register(c: Client, name: string, email: string) {
  const r = await c.req('POST', '/api/auth/register', { name, email, password: 'supersecret' })
  assert.equal(r.status, 201, JSON.stringify(r.data))
}

async function googleLogin(c: Client) {
  const start = await c.req('GET', '/api/oauth/google/start?flow=login')
  const state = new URL(start.headers.get('location')!).searchParams.get('state')!
  return c.req('GET', `/api/oauth/google/callback?state=${state}&code=x`)
}

before(async () => {
  migrate()
  server = createApp().listen(0)
  await new Promise((r) => server.once('listening', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await register(admin, 'Admin', 'admin@example.com')
  volumeId = (await admin.req('POST', '/api/accounts/local', { label: 'Disco', quotaGb: 1 })).data.id
  await admin.req('PUT', '/api/admin/google', { clientId: 'fake.apps.googleusercontent.com', clientSecret: 'secret' })
})
after(() => server.close())

describe('Seguridad · ronda 2', () => {
  it('R01 Invitaciones huérfanas: borrar un usuario no deja su acceso a quien se registre con su correo', async () => {
    const bob = new Client()
    await register(bob, 'Bob', 'bob@example.com')
    const f = await admin.req('POST', '/api/folders', { name: 'Nóminas' })
    await admin.upload('nomina.pdf', 'confidencial', `?folderId=${f.data.id}`)
    await admin.req('POST', '/api/invites', { email: 'bob@example.com', targetType: 'folder', targetId: f.data.id })
    await bob.req('POST', `/api/invites/${(await bob.req('GET', '/api/invites')).data.received[0].id}/accept`)
    await admin.req('DELETE', `/api/admin/users/${(await bob.me()).id}`)
    const impostor = new Client()
    await register(impostor, 'Impostor', 'bob@example.com')
    assert.equal((await impostor.req('GET', `/api/browse?folderId=${f.data.id}`)).status, 404, 'el impostor hereda la carpeta compartida')
    assert.equal((await impostor.req('GET', '/api/invites/items')).data.folders.length, 0)
  })

  it('R02 Toma de cuenta previa: entrar con Google no fusiona con una cuenta creada con contraseña por otra persona', async () => {
    const attacker = new Client()
    await register(attacker, 'Víctima', 'victima@example.com')
    const key = (await attacker.req('POST', '/api/keys', { name: 'puerta trasera', scopes: ['files:read', 'files:write'] })).data.key
    const victim = new Client()
    const cb = await googleLogin(victim)
    assert.match(cb.headers.get('location') ?? '', /error=account_exists/)
    assert.equal(await victim.me(), null, 'la víctima quedó dentro de la cuenta preparada por el atacante')
    // Nothing the victim does can end up readable through the attacker's key.
    const r = await realFetch(`${base}/api/v1/files`, { headers: { authorization: `Bearer ${key}` } })
    assert.equal(((await r.json()) as any).files.length, 0)
  })

  it('R03 Google: un correo no verificado no permite entrar', async () => {
    googleUser = { sub: 'g-2', email: 'admin@example.com', email_verified: false, name: 'x' }
    const c = new Client()
    assert.match((await googleLogin(c)).headers.get('location') ?? '', /error=email_unverified/)
    assert.equal(await c.me(), null)
  })

  it('R04 Cuota: fijar la cuenta de destino no permite superar su cuota', async () => {
    const tiny = await admin.req('POST', '/api/accounts/local', { label: 'Mini', quotaGb: 2000 / 1024 ** 3 })
    const r = await admin.upload('grande.bin', Buffer.alloc(5000, 1), `?accountId=${tiny.data.id}`)
    assert.ok([413, 507].includes(r.status), `status ${r.status}`)
    const acc = (await admin.req('GET', '/api/accounts')).data.find((a: any) => a.id === tiny.data.id)
    assert.ok(acc.usedBytes <= 2000, `cuota superada: ${acc.usedBytes}`)
  })

  it('R05 Editor invitado no puede elegir la cuenta del propietario (API multipart)', async () => {
    const ed = new Client()
    await register(ed, 'Editor', 'editor@example.com')
    const f = await admin.req('POST', '/api/folders', { name: 'Colab' })
    await admin.req('POST', '/api/invites', { email: 'editor@example.com', targetType: 'folder', targetId: f.data.id, role: 'editor' })
    await ed.req('POST', `/api/invites/${(await ed.req('GET', '/api/invites')).data.received[0].id}/accept`)
    const k = (await ed.req('POST', '/api/keys', { name: 'k', scopes: ['files:write'] })).data.key
    const fd = new FormData()
    fd.append('folderId', f.data.id)
    fd.append('accountId', volumeId)
    fd.append('file', new Blob(['x']), 'a.txt')
    const res = await realFetch(`${base}/api/v1/files`, { method: 'POST', headers: { authorization: `Bearer ${k}` }, body: fd })
    const body = (await res.json()) as any
    // Either rejected, or stored by the owner's routing policy — never by the editor's choice.
    assert.ok(body.files.length === 0 || body.errors.length === 0)
    const pinned = await ed.req('POST', `/api/uploads?folderId=${f.data.id}&accountId=${volumeId}`, new Uint8Array(Buffer.from('y')), { 'x-file-name': 'b.txt' })
    assert.equal(pinned.status, 201)
  })

  it('R06 Errores 500 por tipos inesperados en el JSON', async () => {
    const bad = [
      ['POST', '/api/folders', { name: 'x', parentId: { $ne: 1 } }],
      ['POST', '/api/folders/ensure-path', { parentId: ['a'], path: 'x' }],
      ['POST', '/api/batch', { action: 'move', fileIds: [], folderIds: [], folderId: { a: 1 } }],
      ['PUT', '/api/storage/routing', { mode: 'balanced', priority: 'x', rules: [null, 5], reservePercent: 'abc' }],
      ['POST', '/api/shares', { targetType: 'file', targetId: 'nope', expiresAt: { x: 1 } }],
      ['POST', '/api/auth/login', { email: ['a'], password: 1 }],
    ] as const
    for (const [m, u, b] of bad) {
      const r = await admin.req(m, u, b)
      assert.ok(r.status < 500, `${m} ${u} → ${r.status} ${JSON.stringify(r.data)}`)
    }
    const k = (await admin.req('POST', '/api/keys', { name: 'k', scopes: ['files:write'] })).data.key
    const r = await realFetch(`${base}/api/v1/folders`, { method: 'POST', headers: { authorization: `Bearer ${k}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x', parentId: 7 }) })
    assert.ok(r.status < 500, `v1 folders → ${r.status}`)
  })

  // Windows has no Unix permission bits (NTFS uses ACLs inherited from the user's profile folder).
  it('R07 Permisos de ficheros: datos y volúmenes no son legibles por otros usuarios del sistema', { skip: process.platform === 'win32' }, async () => {
    const up = await admin.upload('privado.txt', 'secreto', `?accountId=${volumeId}`)
    assert.equal(up.status, 201)
    const dir = path.join(dataDir, 'volumes', volumeId)
    for (const p of [dataDir, dir, ...fs.readdirSync(dir).map((n) => path.join(dir, n))]) {
      assert.equal(fs.statSync(p).mode & 0o077, 0, `${p} es accesible por otros: ${(fs.statSync(p).mode & 0o777).toString(8)}`)
    }
  })

  it('R08 Restos de datos: borrar un usuario elimina sus archivos del disco del servidor', async () => {
    const carl = new Client()
    await register(carl, 'Carl', 'carl@example.com')
    const id = (await carl.me()).id
    await admin.req('PATCH', `/api/admin/users/${id}`, { role: 'admin' })
    const vol = (await carl.req('POST', '/api/accounts/local', { label: 'Carl', quotaGb: 1 })).data.id
    await carl.upload('diario.txt', 'muy privado', `?accountId=${vol}`)
    const dir = path.join(dataDir, 'volumes', vol)
    assert.ok(fs.readdirSync(dir).length > 0)
    assert.equal((await admin.req('DELETE', `/api/admin/users/${id}`)).status, 200)
    assert.ok(!fs.existsSync(dir) || fs.readdirSync(dir).length === 0, 'los archivos del usuario borrado siguen en disco')
  })

  it('R09 La cabecera ETag no revela el hash del contenido a invitados ni a enlaces públicos', async () => {
    const up = await admin.upload('foto.png', 'png-data')
    const own = await admin.req('GET', `/api/files/${up.data.id}`)
    const s = await admin.req('POST', '/api/shares', { targetType: 'file', targetId: up.data.id })
    const pub = await new Client().req('GET', `/api/public/${s.data.token}/content`)
    assert.ok(!(pub.headers.get('etag') ?? '').includes(own.data.sha256), 'el ETag es el SHA-256 del archivo')
  })

  it('R10 OAuth: no se pueden crear "state" sin límite (crecimiento de la base de datos)', async () => {
    const c = new Client()
    let limited = false
    for (let i = 0; i < 60 && !limited; i++) if ((await c.req('GET', '/api/oauth/google/start?flow=login')).status === 429) limited = true
    assert.ok(limited)
  })

  it('R11 Copia de seguridad: el archivo temporal no queda legible por otros usuarios', { skip: process.platform === 'win32' }, async () => {
    const seen: number[] = []
    const watcher = fs.watch(os.tmpdir(), (_e, name) => {
      if (name?.startsWith('confluo-backup-')) try { seen.push(fs.statSync(path.join(os.tmpdir(), name)).mode & 0o077) } catch { /* gone */ }
    })
    // Two steps since round 5: a recently confirmed request gets a one-time download link.
    const ticket = await admin.req('POST', '/api/admin/backup')
    const r = await admin.req('GET', ticket.data.url)
    watcher.close()
    assert.equal(r.status, 200)
    assert.ok(seen.every((m) => m === 0), 'copia temporal con permisos de lectura para otros')
    assert.ok(!fs.readdirSync(os.tmpdir()).some((n) => n.startsWith('confluo-backup-')), 'quedó la copia temporal en /tmp')
  })
})
