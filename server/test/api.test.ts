import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { AddressInfo } from 'node:net'

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'confluo-test-'))
process.env.CONFLUO_DB = ':memory:'
process.env.REGISTRATION = 'open'
process.env.MAX_UPLOAD_BYTES = String(5 * 1024 * 1024)

const { migrate } = await import('../src/db.js')
const { createApp } = await import('../src/app.js')

let base = ''
let server: import('node:http').Server

class Client {
  cookie = ''
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { 'x-confluo': '1', ...headers }
    if (this.cookie) h.cookie = this.cookie
    let payload: any = body
    if (body !== undefined && !(body instanceof Uint8Array) && typeof body !== 'string' && !(body instanceof FormData)) {
      h['content-type'] = 'application/json'
      payload = JSON.stringify(body)
    }
    const res = await fetch(base + url, { method, headers: h, body: payload, redirect: 'manual' })
    const set = res.headers.get('set-cookie')
    if (set) this.cookie = set.split(';')[0]
    const type = res.headers.get('content-type') ?? ''
    const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer())
    return { status: res.status, data: data as any, headers: res.headers }
  }
  upload(name: string, content: string | Buffer, folderId?: string) {
    const buf = typeof content === 'string' ? Buffer.from(content) : content
    return this.req('POST', `/api/uploads${folderId ? `?folderId=${folderId}` : ''}`, new Uint8Array(buf), {
      'x-file-name': encodeURIComponent(name), 'content-type': 'application/octet-stream',
    })
  }
}

const alice = new Client()
const bob = new Client()

before(async () => {
  migrate()
  server = createApp().listen(0)
  await new Promise((r) => server.once('listening', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(() => server.close())

describe('Confluo API', () => {
  let accA = ''
  let accB = ''
  let folderId = ''
  let fileId = ''

  it('registers the first user as admin', async () => {
    const r = await alice.req('POST', '/api/auth/register', { name: 'Alice', email: 'alice@example.com', password: 'supersecret' })
    assert.equal(r.status, 201)
    const me = await alice.req('GET', '/api/auth/me')
    assert.equal(me.data.user.role, 'admin')
    await bob.req('POST', '/api/auth/register', { name: 'Bob', email: 'bob@example.com', password: 'supersecret' })
    assert.equal((await bob.req('GET', '/api/auth/me')).data.user.role, 'user')
  })

  it('rejects writes without the CSRF header and requests without a session', async () => {
    const anon = new Client()
    assert.equal((await anon.req('GET', '/api/files?view=recent')).status, 401)
    const r = await fetch(`${base}/api/folders`, { method: 'POST', headers: { cookie: alice.cookie, 'content-type': 'application/json' }, body: '{"name":"x"}' })
    assert.equal(r.status, 403)
  })

  it('connects two local volumes with quotas', async () => {
    const a = await alice.req('POST', '/api/accounts/local', { label: 'Disco A', quotaGb: 0.001 })
    assert.equal(a.status, 201, JSON.stringify(a.data))
    accA = a.data.id
    const b = await alice.req('POST', '/api/accounts/local', { label: 'Disco B', quotaGb: 0.002 })
    accB = b.data.id
    assert.equal(b.data.totalBytes, Math.round(0.002 * 1024 ** 3))
  })

  it('routes uploads to the account with most free space', async () => {
    const f = await alice.req('POST', '/api/folders', { name: 'Fotos', color: '#ff8800', icon: '📷' })
    folderId = f.data.id
    const up = await alice.upload('hola.txt', 'hola mundo', folderId)
    assert.equal(up.status, 201, JSON.stringify(up.data))
    fileId = up.data.id
    assert.equal(up.data.accountId, accB)
    assert.equal(up.data.size, 10)
    assert.equal(up.data.kind, 'document')
  })

  it('serves content with range requests', async () => {
    const full = await alice.req('GET', `/api/files/${fileId}/content`)
    assert.equal(full.data.toString(), 'hola mundo')
    const part = await alice.req('GET', `/api/files/${fileId}/content`, undefined, { range: 'bytes=5-' })
    assert.equal(part.status, 206)
    assert.equal(part.data.toString(), 'mundo')
  })

  it('respects priority routing and type rules', async () => {
    await alice.req('PUT', '/api/storage/routing', { mode: 'priority', priority: [accA, accB], rules: [{ kind: 'image', accountId: accB }] })
    const t = await alice.upload('nota.md', '# hi')
    assert.equal(t.data.accountId, accA)
    const img = await alice.upload('foto.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    assert.equal(img.data.accountId, accB)
    assert.equal(img.data.mime, 'image/png')
  })

  it('renames, tags, stars, searches and finds duplicates', async () => {
    await alice.req('PATCH', `/api/files/${fileId}`, { name: 'saludo.txt', tags: ['Trabajo', 'urgente'], starred: true })
    const s = await alice.req('GET', '/api/files?q=urgente')
    assert.equal(s.data.files.length, 1)
    assert.equal((await alice.req('GET', '/api/files?view=starred')).data.files[0].name, 'saludo.txt')
    await alice.upload('copia.txt', 'hola mundo')
    const d = await alice.req('GET', '/api/storage/duplicates')
    assert.equal(d.data.length, 1)
    assert.equal(d.data[0].files.length, 2)
  })

  it('transfers a file between accounts', async () => {
    const r = await alice.req('POST', `/api/files/${fileId}/transfer`, { accountId: accA })
    assert.equal(r.status, 200, JSON.stringify(r.data))
    assert.equal(r.data.accountId, accA)
    assert.equal((await alice.req('GET', `/api/files/${fileId}/content`)).data.toString(), 'hola mundo')
  })

  it('shares a file with password, expiry-free and a download limit', async () => {
    const s = await alice.req('POST', '/api/shares', { targetType: 'file', targetId: fileId, password: 'clave-abcd', maxDownloads: 1 })
    assert.equal(s.status, 201)
    const anon = new Client()
    const meta = await anon.req('GET', `/api/public/${s.data.token}`)
    assert.equal(meta.data.needsPassword, true)
    assert.equal((await anon.req('POST', `/api/public/${s.data.token}/unlock`, { password: 'nope' })).status, 401)
    const { data } = await anon.req('POST', `/api/public/${s.data.token}/unlock`, { password: 'clave-abcd' })
    const dl = await anon.req('GET', `/api/public/${s.data.token}/content?download=1`)
    assert.equal(dl.data.toString(), 'hola mundo')
    assert.equal((await anon.req('GET', `/api/public/${s.data.token}/content?download=1`)).status, 410)
  })

  it('shares a folder publicly and lets visitors browse it', async () => {
    const s = await alice.req('POST', '/api/shares', { targetType: 'folder', targetId: folderId })
    const anon = new Client()
    const meta = await anon.req('GET', `/api/public/${s.data.token}`)
    assert.equal(meta.data.type, 'folder')
    assert.equal(meta.data.files.length, 1)
    const c = await anon.req('GET', `/api/public/${s.data.token}/files/${meta.data.files[0].id}/content`)
    assert.equal(c.data.toString(), 'hola mundo')
    // Files outside the shared folder are not reachable through the link.
    const other = (await alice.req('GET', '/api/files?q=nota')).data.files[0]
    assert.equal((await anon.req('GET', `/api/public/${s.data.token}/files/${other.id}/content`)).status, 404)
  })

  it('invites another user as editor of a folder', async () => {
    const up = await alice.upload('plan.txt', 'plan secreto', folderId)
    assert.equal((await bob.req('GET', `/api/files/${up.data.id}`)).status, 404)
    await alice.req('POST', '/api/invites', { email: 'bob@example.com', targetType: 'folder', targetId: folderId, role: 'editor' })
    const inv = await bob.req('GET', '/api/invites')
    assert.equal(inv.data.received.length, 1)
    await bob.req('POST', `/api/invites/${inv.data.received[0].id}/accept`)
    const items = await bob.req('GET', '/api/invites/items')
    assert.equal(items.data.folders[0].id, folderId)
    const browse = await bob.req('GET', `/api/browse?folderId=${folderId}`)
    assert.equal(browse.data.role, 'editor')
    assert.ok(browse.data.files.some((f: any) => f.name === 'plan.txt'))
    // Bob uploads into Alice's folder: it lands on Alice's storage.
    const bobUp = await bob.upload('de-bob.txt', 'hola alice', folderId)
    assert.equal(bobUp.status, 201, JSON.stringify(bobUp.data))
    assert.equal(bobUp.data.ownerId, (await alice.req('GET', '/api/auth/me')).data.user.id)
    // ...but cannot delete
    assert.equal((await bob.req('POST', '/api/batch', { action: 'trash', fileIds: [bobUp.data.id] })).status, 403)
  })

  it('moves to trash with the folder and restores together', async () => {
    await alice.req('POST', '/api/batch', { action: 'trash', folderIds: [folderId] })
    const root = await alice.req('GET', '/api/browse')
    assert.ok(!root.data.folders.some((f: any) => f.id === folderId))
    const trash = await alice.req('GET', '/api/files?view=trash')
    assert.equal(trash.data.folders.length, 1)
    await alice.req('POST', '/api/batch', { action: 'restore', folderIds: [folderId] })
    const again = await alice.req('GET', `/api/browse?folderId=${folderId}`)
    assert.ok(again.data.files.length >= 2)
  })

  it('downloads a folder as zip', async () => {
    const t = await alice.req('POST', '/api/zip', { folderIds: [folderId] })
    const z = await alice.req('GET', t.data.url)
    assert.equal(z.status, 200)
    assert.equal(z.data.subarray(0, 2).toString(), 'PK')
  })

  it('refuses uploads when no account has room', async () => {
    const big = Buffer.alloc(3 * 1024 * 1024, 1)
    const r = await alice.upload('grande.bin', big)
    assert.equal(r.status, 507)
  })

  it('uploads and lists through the API with a key', async () => {
    const k = await alice.req('POST', '/api/keys', { name: 'CI', scopes: ['files:read', 'files:write'] })
    const fd = new FormData()
    fd.append('file', new Blob(['desde la api']), 'api.txt')
    const up = await fetch(`${base}/api/v1/files`, { method: 'POST', headers: { authorization: `Bearer ${k.data.key}` }, body: fd })
    assert.equal(up.status, 201)
    const list = await fetch(`${base}/api/v1/files?q=api`, { headers: { authorization: `Bearer ${k.data.key}` } })
    assert.equal(((await list.json()) as any).files[0].name, 'api.txt')
    const noScope = await fetch(`${base}/api/v1/storage`, { headers: { authorization: `Bearer ${k.data.key}` } })
    assert.equal(noScope.status, 403)
  })

  it('evacuates an account and then disconnects it', async () => {
    assert.equal((await alice.req('DELETE', `/api/accounts/${accA}`)).status, 409)
    const ev = await alice.req('POST', `/api/accounts/${accA}/evacuate`)
    assert.equal(ev.data.failed.length, 0, JSON.stringify(ev.data))
    assert.equal((await alice.req('DELETE', `/api/accounts/${accA}`)).status, 200)
  })

  it('imports files that were placed directly in a volume', async () => {
    const acc = (await alice.req('GET', '/api/accounts')).data.find((a: any) => a.id === accB)
    assert.ok(acc)
    const dir = path.join(process.env.DATA_DIR!, 'volumes', accB)
    fs.writeFileSync(path.join(dir, 'manual.pdf'), 'pdf!')
    const r = await alice.req('POST', `/api/accounts/${accB}/import`)
    assert.equal(r.data.imported, 1)
  })

  it('empties the trash and frees space', async () => {
    const before = (await alice.req('GET', '/api/storage/summary')).data.usedBytes
    await alice.req('POST', '/api/batch', { action: 'trash', fileIds: [fileId] })
    await alice.req('POST', '/api/trash/empty')
    const afterSum = (await alice.req('GET', '/api/storage/summary')).data.usedBytes
    assert.equal(before - afterSum, 10)
    assert.ok((await alice.req('GET', '/api/activity')).data.length > 10)
  })
})
