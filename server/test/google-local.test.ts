/**
 * Google Drive without a Google Cloud project (through rclone), up to 4 linked Google accounts
 * pooled into one storage, and "Pasar desde Google Drive". rclone is replaced by a fake that keeps
 * each Google Drive in a folder on disk.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { AddressInfo } from 'node:net'

const skip = process.platform === 'win32' ? 'the fake rclone is a shell script' : false
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'confluo-glocal-'))
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'confluo-fake-rclone-'))
const bin = path.join(state, 'rclone')
fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${path.join(import.meta.dirname, 'fixtures', 'fake-rclone.mjs')}" "${state}" "$@"\n`, { mode: 0o755 })
process.env.DATA_DIR = dataDir
process.env.CONFLUO_DB = ':memory:'
process.env.RCLONE_BIN = bin
process.env.REGISTRATION = 'open'

// Who each fake Google token belongs to (answers Drive's "about" call).
const people: Record<string, { emailAddress: string; displayName: string; permissionId: string }> = {}
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input instanceof Request ? input.url : input)
  // Google OAuth (only used by G12, when an administrator configures their own Google app).
  if (url.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'oauth-at', refresh_token: 'oauth-rt', expires_in: 3600, scope: 'openid https://www.googleapis.com/auth/drive' })
  if (url.startsWith('https://openidconnect.googleapis.com/')) return Response.json({ sub: 'oauth-sub-9', email: 'persona9@gmail.com', email_verified: true, name: 'Persona 9' })
  if (url.startsWith('https://www.googleapis.com/drive/v3/about')) {
    const tok = String(new Headers(init?.headers).get('authorization')).replace('Bearer ', '')
    return people[tok] ? Response.json({ user: people[tok] }) : new Response('{}', { status: 401 })
  }
  return realFetch(input, init)
}) as typeof fetch

const { migrate } = await import('../src/db.js')
const { createApp } = await import('../src/app.js')

let base = ''
let server: http.Server

class Client {
  cookies = new Map<string, string>()
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { 'x-confluo': '1', ...headers }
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
}

function person(n: number) {
  const tok = `tok${n}`
  people[tok] = { emailAddress: `persona${n}@gmail.com`, displayName: `Persona ${n}`, permissionId: `perm${n}` }
  return { tok, token: JSON.stringify({ access_token: tok, refresh_token: `r${n}`, token_type: 'Bearer', expiry: '2030-01-01T00:00:00Z' }) }
}

/** Runs the whole sign-in: start, "approve" in Google (the fake), then poll until it finishes. */
async function google(c: Client, n: number, flow: 'login' | 'connect') {
  const p = person(n)
  const start = await c.req('POST', '/api/google-local/start', { flow })
  if (start.status !== 200) return start
  assert.match(start.data.url, /^http:\/\/127\.0\.0\.1:53682\/auth\?state=/)
  fs.writeFileSync(path.join(state, 'approve'), p.token)
  for (let i = 0; i < 100; i++) {
    const r = await c.req('GET', `/api/google-local/${start.data.id}`)
    if (r.data.status !== 'waiting') return { ...r, id: start.data.id }
    await new Promise((res) => setTimeout(res, 50))
  }
  throw new Error('sign-in never finished')
}

const waitJob = async (c: Client, id: string) => {
  for (let i = 0; i < 200; i++) {
    const j = (await c.req('GET', `/api/drive/imports/${id}`)).data
    if (!['scanning', 'running'].includes(j.status)) return j
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('import never finished')
}

const me = new Client()
const GiB = 1024 ** 3

before(async () => {
  migrate()
  server = createApp().listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(() => server.close())

describe('Google Drive sin Google Cloud (rclone)', { skip }, () => {
  it('G01 El servidor ofrece "Entrar con Google" sin credenciales de Google Cloud', async () => {
    const r = await me.req('GET', '/api/auth/me')
    assert.equal(r.data.server.googleLogin, false)
    assert.equal(r.data.server.googleLocal, true)
    assert.equal(r.data.server.onDevice, true)
    assert.equal(r.data.server.maxGoogleAccounts, 4)
  })

  it('G02 Entrar con Google crea la cuenta y enlaza su Google Drive automáticamente', async () => {
    const r = await google(me, 1, 'login')
    assert.equal(r.data.status, 'done', JSON.stringify(r.data))
    const user = (await me.req('GET', '/api/auth/me')).data.user
    assert.equal(user.email, 'persona1@gmail.com')
    const accounts = (await me.req('GET', '/api/accounts')).data
    assert.equal(accounts.length, 1)
    assert.equal(accounts[0].provider, 'gdrive_rc')
    assert.equal(accounts[0].totalBytes, 15 * GiB)
  })

  it('G03 Hasta 4 cuentas de Google, y sus GB se suman en un solo almacenamiento', async () => {
    for (const n of [2, 3, 4]) assert.equal((await google(me, n, 'connect')).data.status, 'done')
    const summary = (await me.req('GET', '/api/storage/summary')).data
    assert.equal(summary.accountCount, 4)
    assert.equal(summary.totalBytes, 60 * GiB)
    const fifth = await google(me, 5, 'connect')
    assert.equal(fifth.status, 400)
    assert.equal(fifth.data.code, 'GOOGLE_LIMIT')
  })

  it('G04 Entrar con cualquiera de las cuentas de Google enlazadas abre la misma cuenta de Confluo', async () => {
    const other = new Client()
    assert.equal((await google(other, 3, 'login')).data.status, 'done')
    assert.equal((await other.req('GET', '/api/auth/me')).data.user.email, 'persona1@gmail.com')
  })

  it('G05 Una cuenta de Google ya enlazada no se puede enlazar a otro usuario', async () => {
    const stranger = new Client()
    assert.equal((await google(stranger, 6, 'login')).data.status, 'done')
    const r = await google(stranger, 2, 'connect')
    assert.equal(r.data.status, 'error')
    assert.equal(r.data.error, 'google_in_use')
  })

  it('G06 Google solo recibe datos cifrados con nombre aleatorio, y el token nunca va en la línea de órdenes', async () => {
    const up = await me.req('POST', '/api/uploads', new Uint8Array(Buffer.from('contenido muy secreto 1234567890')), { 'x-file-name': 'secreto.txt' })
    assert.equal(up.status, 201, JSON.stringify(up.data))
    const stored = fs.readdirSync(state, { recursive: true }).map(String).filter((f) => f.includes(`Confluo${path.sep}`))
    assert.equal(stored.length, 1)
    assert.ok(!stored[0].includes('secreto'), `Google ve el nombre real del archivo: ${stored[0]}`)
    assert.match(stored[0], /-confluo\.bin$/)
    assert.ok(!fs.readFileSync(path.join(state, stored[0])).includes('muy secreto'), 'Google recibió el archivo sin cifrar')
    assert.equal((await me.req('GET', `/api/files/${up.data.id}/content`)).data.toString(), 'contenido muy secreto 1234567890')
    const part = await me.req('GET', `/api/files/${up.data.id}/content`, undefined, { range: 'bytes=10-15' })
    assert.equal(part.data.toString(), 'muy se')
    const argv = fs.readFileSync(path.join(state, 'argv.log'), 'utf8')
    assert.ok(!/access_token|refresh_token|tok1/.test(argv), 'el token aparece en los argumentos de rclone')
  })

  it('G07 Pasar desde Google Drive: carpetas completas, documentos de Google convertidos, sin duplicar', async () => {
    const drive = path.join(state, 'tok2', 'mydrive')
    fs.mkdirSync(path.join(drive, 'Viaje', 'Fotos'), { recursive: true })
    fs.writeFileSync(path.join(drive, 'Viaje', 'itinerario.pdf'), 'PDF del viaje')
    fs.writeFileSync(path.join(drive, 'Viaje', 'Fotos', 'playa.jpg'), 'JPEG playa')
    fs.writeFileSync(path.join(drive, 'Viaje', 'Presupuesto.docx.native'), 'texto del doc')
    const acc = (await me.req('GET', '/api/accounts')).data.find((a: any) => a.label === 'persona2@gmail.com')

    const root = (await me.req('GET', `/api/drive/${acc.id}/browse?parent=root`)).data.items
    assert.ok(root.some((i: any) => i.name === 'Viaje' && i.folder))
    assert.ok(!root.some((i: any) => i.name === 'Confluo'), 'la carpeta interna de Confluo no debe mostrarse')

    const viaje = root.find((i: any) => i.name === 'Viaje')
    const start = await me.req('POST', `/api/drive/${acc.id}/import`, { items: [viaje.id], newFolder: 'Desde Google Drive', deleteOriginal: true })
    assert.equal(start.status, 202, JSON.stringify(start.data))
    const job = await waitJob(me, start.data.id)
    assert.equal(job.status, 'done', JSON.stringify(job))
    assert.equal(job.imported, 3)
    assert.equal(job.errors.length, 0, JSON.stringify(job.errors))
    assert.equal(job.keptOriginals, 1)

    const found = (await me.req('GET', '/api/files?q=playa')).data.files
    assert.equal(found.length, 1)
    assert.match(found[0].path, /Desde Google Drive \/ Viaje \/ Fotos/)
    assert.equal((await me.req('GET', `/api/files/${found[0].id}/content`)).data.toString(), 'JPEG playa')
    const doc = (await me.req('GET', '/api/files?q=Presupuesto')).data.files[0]
    assert.equal(doc.name, 'Presupuesto.docx')
    assert.equal((await me.req('GET', `/api/files/${doc.id}/content`)).data.toString(), 'DOCX:texto del doc')
    // Moved: binary originals went to the Google Drive trash; the Google document stays.
    assert.ok(fs.existsSync(path.join(state, 'tok2', 'trash', 'playa.jpg')))
    assert.ok(fs.existsSync(path.join(drive, 'Viaje', 'Presupuesto.docx.native')))
  })

  it('G08 Importar otra vez no duplica archivos', async () => {
    const drive = path.join(state, 'tok3', 'mydrive')
    fs.mkdirSync(drive, { recursive: true })
    fs.writeFileSync(path.join(drive, 'notas.txt'), 'hola')
    const acc = (await me.req('GET', '/api/accounts')).data.find((a: any) => a.label === 'persona3@gmail.com')
    const item = (await me.req('GET', `/api/drive/${acc.id}/browse?parent=root`)).data.items.find((i: any) => i.name === 'notas.txt')
    const a = await waitJob(me, (await me.req('POST', `/api/drive/${acc.id}/import`, { items: [item.id] })).data.id)
    const b = await waitJob(me, (await me.req('POST', `/api/drive/${acc.id}/import`, { items: [item.id] })).data.id)
    assert.deepEqual([a.imported, b.imported, b.skipped], [1, 0, 1])
  })

  it('G09 Rutas maliciosas de Google Drive se rechazan', async () => {
    const acc = (await me.req('GET', '/api/accounts')).data[0]
    assert.equal((await me.req('GET', `/api/drive/${acc.id}/browse?parent=${encodeURIComponent('p:../../etc')}`)).status, 502)
    const j = await waitJob(me, (await me.req('POST', `/api/drive/${acc.id}/import`, { items: ['p:../tok2/mydrive/Viaje'] })).data.id)
    assert.equal(j.imported, 0)
    assert.equal(j.errors.length, 1)
  })

  it('G10 Solo desde este mismo equipo, y cada inicio de sesión pertenece a un solo navegador', async () => {
    const viaProxy = await new Client().req('POST', '/api/google-local/start', { flow: 'login' }, { 'x-forwarded-for': '192.168.1.50' })
    assert.equal(viaProxy.status, 403)
    assert.equal(viaProxy.data.code, 'GOOGLE_LOCAL_ONLY')
    const a = new Client()
    const start = await a.req('POST', '/api/google-local/start', { flow: 'login' })
    assert.equal(start.status, 200)
    assert.equal((await new Client().req('GET', `/api/google-local/${start.data.id}`)).status, 404, 'otro navegador pudo recoger el inicio de sesión')
    assert.equal((await a.req('POST', `/api/google-local/${start.data.id}/cancel`)).status, 200)
  })

  it('G11 Otra cuenta no puede explorar ni importar desde mi Google Drive', async () => {
    const acc = (await me.req('GET', '/api/accounts')).data[0]
    const stranger = new Client()
    await google(stranger, 7, 'login')
    assert.equal((await stranger.req('GET', `/api/drive/${acc.id}/browse?parent=root`)).status, 404)
    assert.equal((await stranger.req('POST', `/api/drive/${acc.id}/import`, { items: ['p:x'] })).status, 404)
  })

  it('G12 El límite de 4 cuentas también vale con una app de Google propia (OAuth)', async () => {
    await me.req('PUT', '/api/admin/google', { clientId: 'fake.apps.googleusercontent.com', clientSecret: 'secret' })
    const start = await me.req('GET', '/api/oauth/google/start?flow=connect')
    assert.equal(start.status, 302)
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!
    const cb = await me.req('GET', `/api/oauth/google/callback?state=${state}&code=x`)
    assert.match(cb.headers.get('location') ?? '', /\/storage\?error=google_limit/)
    assert.equal((await me.req('GET', '/api/accounts')).data.length, 4)
    await me.req('PUT', '/api/admin/google', { clear: true })
  })
})
