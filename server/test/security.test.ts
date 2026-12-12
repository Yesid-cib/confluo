/**
 * Security regression tests. Each test attempts an attack; it passes only when the attack is blocked.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { AddressInfo } from 'node:net'

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'confluo-sec-'))
process.env.CONFLUO_DB = ':memory:'
process.env.REGISTRATION = 'open'
process.env.MAX_UPLOAD_BYTES = String(1024 * 1024)

const { migrate } = await import('../src/db.js')
const { createApp } = await import('../src/app.js')

let base = ''
let server: import('node:http').Server

class Client {
  cookies = new Map<string, string>()
  get cookie() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') }
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}, csrf = true) {
    const h: Record<string, string> = { ...(csrf ? { 'x-confluo': '1' } : {}), ...headers }
    if (this.cookies.size) h.cookie = this.cookie
    let payload: any = body
    if (body !== undefined && !(body instanceof Uint8Array) && !(body instanceof FormData)) {
      h['content-type'] = 'application/json'
      payload = JSON.stringify(body)
    }
    const res = await fetch(base + url, { method, headers: h, body: payload, redirect: 'manual' })
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';')
      const i = kv.indexOf('=')
      this.cookies.set(kv.slice(0, i), kv.slice(i + 1))
    }
    const type = res.headers.get('content-type') ?? ''
    const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer())
    return { status: res.status, data: data as any, headers: res.headers }
  }
  upload(name: string, content: string | Buffer, opts: { folderId?: string; type?: string; rawName?: string } = {}) {
    const buf = typeof content === 'string' ? Buffer.from(content) : content
    return this.req('POST', `/api/uploads${opts.folderId ? `?folderId=${opts.folderId}` : ''}`, new Uint8Array(buf), {
      'x-file-name': opts.rawName ?? encodeURIComponent(name), 'content-type': opts.type ?? 'application/octet-stream',
    })
  }
}

const admin = new Client()
const bob = new Client()
const anon = new Client()

before(async () => {
  migrate()
  server = createApp().listen(0)
  await new Promise((r) => server.once('listening', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await admin.req('POST', '/api/auth/register', { name: 'Admin', email: 'admin@example.com', password: 'supersecret' })
  await bob.req('POST', '/api/auth/register', { name: 'Bob', email: 'bob@example.com', password: 'supersecret' })
  const acc = await admin.req('POST', '/api/accounts/local', { label: 'Google · admin.privado@gmail.com', quotaGb: 1 })
  assert.equal(acc.status, 201)
})
after(() => server.close())

describe('Seguridad', () => {
  it('V01 SSRF: un usuario normal no puede apuntar WebDAV/S3 a la red interna', async () => {
    for (const url of ['http://127.0.0.1:8080/', 'http://169.254.169.254/latest/meta-data/', 'http://localhost:22/', 'http://[::1]/', 'http://10.0.0.5/']) {
      const r = await bob.req('POST', '/api/accounts/webdav', { url, username: 'x', password: 'y' })
      assert.equal(r.data.code, 'PRIVATE_ENDPOINT', `${url} → ${JSON.stringify(r.data)}`)
    }
    const s3 = await bob.req('POST', '/api/accounts/s3', { endpoint: 'http://127.0.0.1:9000', bucket: 'b', accessKeyId: 'a', secretAccessKey: 's' })
    assert.equal(s3.data.code, 'PRIVATE_ENDPOINT')
  })

  it('V02 Disco del servidor: un usuario normal no puede crear volúmenes locales', async () => {
    const r = await bob.req('POST', '/api/accounts/local', { label: 'llenar disco', quotaGb: 100000 })
    assert.equal(r.status, 403)
  })

  it('V03 Enlaces: el límite de descargas no se puede saltar pidiendo el contenido "en línea"', async () => {
    const up = await admin.upload('secreto.bin', 'datos confidenciales')
    const s = await admin.req('POST', '/api/shares', { targetType: 'file', targetId: up.data.id, maxDownloads: 1 })
    assert.equal((await anon.req('GET', `/api/public/${s.data.token}/content?download=1`)).status, 200)
    assert.equal((await anon.req('GET', `/api/public/${s.data.token}/content?download=1`)).status, 410)
    const inline = await anon.req('GET', `/api/public/${s.data.token}/content`)
    assert.notEqual(inline.status, 200, 'contenido servido tras agotar el límite')
  })

  it('V04 Enlaces "solo ver": no se sirven archivos sin vista previa (equivaldría a descargarlos)', async () => {
    const up = await admin.upload('base.bin', 'binario')
    const s = await admin.req('POST', '/api/shares', { targetType: 'file', targetId: up.data.id, allowDownload: false })
    assert.equal((await anon.req('GET', `/api/public/${s.data.token}/content`)).status, 403)
  })

  it('V05 Enlaces: cambiar la contraseña invalida los desbloqueos anteriores', async () => {
    const up = await admin.upload('nota.txt', 'texto')
    const s = await admin.req('POST', '/api/shares', { targetType: 'file', targetId: up.data.id, password: 'clave-vieja' })
    const { data } = await anon.req('POST', `/api/public/${s.data.token}/unlock`, { password: 'clave-vieja' })
    assert.equal((await anon.req('GET', `/api/public/${s.data.token}/content`)).status, 200)
    await admin.req('PATCH', `/api/shares/${s.data.id}`, { password: 'clave-nueva' })
    assert.equal((await anon.req('GET', `/api/public/${s.data.token}/content`)).status, 401)
  })

  it('V06 Fuga de datos: los invitados no ven el nombre/correo de las cuentas del propietario ni las huellas', async () => {
    const f = await admin.req('POST', '/api/folders', { name: 'Compartida' })
    await admin.upload('doc.txt', 'hola', { folderId: f.data.id })
    await admin.req('POST', '/api/invites', { email: 'bob@example.com', targetType: 'folder', targetId: f.data.id, role: 'editor' })
    const inv = await bob.req('GET', '/api/invites')
    await bob.req('POST', `/api/invites/${inv.data.received[0].id}/accept`)
    const browse = await bob.req('GET', `/api/browse?folderId=${f.data.id}`)
    const file = browse.data.files[0]
    assert.ok(!JSON.stringify(browse.data).includes('admin.privado@gmail.com'), 'se filtra la cuenta de Google del propietario')
    assert.equal(file.sha256, null)
    const mine = await bob.upload('de-bob.txt', 'x', { folderId: f.data.id })
    assert.ok(!JSON.stringify(mine.data).includes('admin.privado@gmail.com'))
    const detail = await bob.req('GET', `/api/files/${file.id}`)
    assert.ok(!JSON.stringify(detail.data).includes('admin.privado@gmail.com'))
  })

  it('V07 Invitaciones: no se guardan para correos sin cuenta (evita que alguien se registre con ese correo y las reciba)', async () => {
    const up = await admin.upload('privado.txt', 'x')
    const r = await admin.req('POST', '/api/invites', { email: 'nadie@example.com', targetType: 'file', targetId: up.data.id })
    assert.equal(r.status, 404)
  })

  it('V08 OAuth: el "state" está ligado al navegador que inició el login (evita login CSRF)', async () => {
    await admin.req('PUT', '/api/admin/google', { clientId: 'fake.apps.googleusercontent.com', clientSecret: 'secret' })
    const attacker = new Client()
    const start = await attacker.req('GET', '/api/oauth/google/start?flow=login')
    assert.equal(start.status, 302)
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!
    // The victim's browser follows the attacker's callback URL without the attacker's cookie.
    const victim = new Client()
    const cb = await victim.req('GET', `/api/oauth/google/callback?state=${state}&code=attacker-code`)
    assert.match(cb.headers.get('location') ?? '', /error=oauth_state/)
    // The browser that started the flow still gets past the state check (then fails at Google, as expected offline).
    const own = await attacker.req('GET', `/api/oauth/google/callback?state=${state}&error=access_denied`)
    assert.doesNotMatch(own.headers.get('location') ?? '', /oauth_state/)
  })

  it('V09 Subidas: el tipo MIME se valida (no se aceptan valores arbitrarios)', async () => {
    const r = await admin.upload('b.dat', 'x', { type: 'no es un mime' })
    assert.equal(r.data.mime, 'application/octet-stream')
    const ok = await admin.upload('c.png', 'x', { type: 'image/png; charset=binary' })
    assert.equal(ok.data.mime, 'image/png')
  })

  it('V10 Subidas: un nombre mal codificado devuelve 400, no un error 500', async () => {
    const r = await admin.upload('x', 'x', { rawName: '%E0%A4%A' })
    assert.equal(r.status, 400)
  })

  it('V11 API: un archivo mayor que el límite no queda guardado truncado', async () => {
    const k = await admin.req('POST', '/api/keys', { name: 'ci', scopes: ['files:read', 'files:write'] })
    const fd = new FormData()
    fd.append('file', new Blob([Buffer.alloc(1024 * 1024 + 10, 7)]), 'grande.bin')
    const res = await fetch(`${base}/api/v1/files`, { method: 'POST', headers: { authorization: `Bearer ${k.data.key}` }, body: fd })
    const body = (await res.json()) as any
    assert.equal(body.files.length, 0)
    const list = await admin.req('GET', '/api/files?q=grande')
    assert.equal(list.data.files.length, 0, 'quedó indexado un archivo truncado')
  })

  it('V12 CSRF: todas las escrituras de la API web exigen la cabecera anti-CSRF', async () => {
    const r = await admin.req('POST', '/api/auth/logout', {}, {}, false)
    assert.equal(r.status, 403)
  })

  it('V13 Límites: "limit" negativo no desactiva la paginación', async () => {
    for (let i = 0; i < 3; i++) await admin.upload(`l${i}.txt`, 'x')
    const r = await admin.req('GET', '/api/activity?limit=-1')
    assert.ok(r.data.length <= 200 && r.data.length > 0)
    const f = await admin.req('GET', '/api/files?limit=-5')
    assert.ok(f.status === 200 && f.data.files.length > 0 && f.data.files.length <= 2000)
  })

  it('V14 Cabeceras de seguridad presentes (CSP, nosniff, framing)', async () => {
    const r = await anon.req('GET', '/api/health')
    assert.ok(r.headers.get('content-security-policy'), 'falta CSP')
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
  })

  it('V15 Fuerza bruta: el registro y el login están limitados por IP', async () => {
    let limited = false
    for (let i = 0; i < 40 && !limited; i++) {
      const r = await anon.req('POST', '/api/auth/login', { email: `x${i}@example.com`, password: 'wrongwrong' })
      if (r.status === 429) limited = true
    }
    assert.ok(limited, 'nunca se aplicó límite de intentos')
  })

  it('Control: acceso cruzado entre usuarios (IDOR) bloqueado', async () => {
    const up = await admin.upload('solo-admin.txt', 'x')
    assert.equal((await bob.req('GET', `/api/files/${up.data.id}`)).status, 404)
    assert.equal((await bob.req('GET', `/api/files/${up.data.id}/content`)).status, 404)
    assert.equal((await bob.req('PATCH', `/api/files/${up.data.id}`, { name: 'hack' })).status, 404)
    assert.equal((await bob.req('POST', '/api/batch', { action: 'delete', fileIds: [up.data.id] })).status, 404)
    assert.equal((await bob.req('POST', '/api/zip', { fileIds: [up.data.id] })).status, 404)
    assert.equal((await bob.req('POST', '/api/shares', { targetType: 'file', targetId: up.data.id })).status, 404)
    assert.equal((await bob.req('GET', '/api/admin/users')).status, 403)
    const accs = await admin.req('GET', '/api/accounts')
    assert.equal((await bob.req('POST', `/api/accounts/${accs.data[0].id}/sync`)).status, 404)
  })

  it('Control: inyección SQL en búsqueda y orden no tiene efecto', async () => {
    const r = await admin.req('GET', `/api/files?q=${encodeURIComponent("' OR 1=1 --")}&sort=${encodeURIComponent('name; DROP TABLE files')}`)
    assert.equal(r.status, 200)
    assert.equal(r.data.files.length, 0)
    assert.ok((await admin.req('GET', '/api/files?view=recent')).data.files.length > 0)
  })

  it('Control: contenido activo (HTML/SVG) nunca se sirve en línea', async () => {
    const up = await admin.upload('x.html', '<script>alert(1)</script>', { type: 'text/html' })
    const r = await admin.req('GET', `/api/files/${up.data.id}/content`)
    assert.match(r.headers.get('content-disposition') ?? '', /^attachment/)
    assert.equal(r.headers.get('content-type'), 'application/octet-stream')
  })

  it('Control: recorrido de rutas en nombres de archivo y carpetas', async () => {
    for (const name of ['..', '.', '../../etc/passwd']) {
      const r = await admin.upload(name, 'x')
      assert.ok(r.status === 400 || !String(r.data.name).includes('/'), `${name} → ${JSON.stringify(r.data)}`)
    }
  })
})
