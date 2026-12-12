// Prueba de humo de un Confluo instalado desde paquete. Se ejecuta con el Node incluido en el paquete.
// Uso: node client.mjs fresh|existing|quick|local|local-otro URL
//   fresh       servidor recién instalado: primera cuenta, volumen local, subida, descarga, Google sin Cloud
//   existing    tras reinstalar: entrar con la cuenta creada y descargar el mismo archivo
//   quick       solo salud y rclone disponible
//   local       modo escritorio, con la dirección que da «confluo open» (…/#clave=…): se abre sin usuario
//               ni contraseña, volumen local, subida, descarga y Google solo como conexión
//   local-otro  otro usuario del mismo equipo con esa misma dirección: no entra y no gasta la clave
import fs from 'node:fs'

const [mode = 'fresh', target = 'http://127.0.0.1:8080'] = process.argv.slice(2)
const local = mode.startsWith('local')
const base = local ? new URL(target).origin : target
const key = local ? new URLSearchParams(new URL(target).hash.slice(1)).get('clave') : null
const STATE = '/tmp/confluo-test-state.json'
const EMAIL = 'ana@ejemplo.com'
const PASSWORD = 'Paquete-de-prueba-2026'
const CONTENT = 'contenido secreto de prueba: ñandú, café y 日本語\n'.repeat(200)

let failures = 0
const pass = (m) => console.log(`PASS ${m}`)
const fail = (m, d) => { failures++; console.log(`FAIL ${m}: ${d}`) }
const expect = (cond, m, d = '') => (cond ? pass(m) : fail(m, d))

const jar = new Map()
async function api(method, path, { body, headers = {}, raw = false } = {}) {
  const h = { 'X-Confluo': '1', ...headers }
  if (jar.size) h.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
  let payload = body
  if (body !== undefined && typeof body !== 'string' && !(body instanceof Uint8Array)) {
    h['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const r = await fetch(base + path, { method, headers: h, body: payload, redirect: 'manual' })
  for (const c of r.headers.getSetCookie()) {
    const [pair] = c.split(';')
    const i = pair.indexOf('=')
    jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim())
  }
  if (raw) return r
  const text = await r.text()
  let json
  try { json = JSON.parse(text) } catch {}
  return { status: r.status, json, text, headers: r.headers }
}

async function waitHealthy() {
  for (let i = 0; i < 160; i++) {
    try {
      const r = await fetch(base + '/api/health')
      if (r.ok && (await r.json()).ok === true) return true
    } catch {}
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

if (!(await waitHealthy())) {
  fail('el servidor responde en /api/health', 'sin respuesta en 40 s')
  process.exit(1)
}
pass(`el servidor responde en ${base}/api/health`)

const me0 = await api('GET', '/api/auth/me')
expect(me0.json?.server?.googleLocal === true, 'rclone incluido detectado (Google sin Google Cloud disponible)', me0.text.slice(0, 300))
if (mode === 'quick') process.exit(failures ? 1 : 0)

if (mode === 'local-otro') {
  const r = await api('POST', '/api/auth/local', { body: { key } })
  expect(r.status === 403, 'otro usuario del mismo equipo no entra, aunque vea la clave', `HTTP ${r.status} ${r.text.slice(0, 200)}`)
  const me = await api('GET', '/api/auth/me')
  expect(me.json?.user === null, 'y sigue sin sesión', me.text.slice(0, 200))
  process.exit(failures ? 1 : 0)
}

let fileId
if (mode === 'local') {
  const page = await api('GET', '/')
  expect(page.status === 200 && page.text.includes('<title>Confluo</title>'), 'la interfaz web carga', `HTTP ${page.status}`)
  expect(me0.json?.server?.local === true && me0.json?.user === null && me0.json?.server?.registration === false, 'modo local: sin cuentas ni registro', JSON.stringify(me0.json?.server))
  const reg = await api('POST', '/api/auth/register', { body: { name: 'Ana García', email: EMAIL, password: PASSWORD } })
  expect(reg.status === 403 && reg.json?.code === 'LOCAL_MODE', 'no se pueden crear cuentas', `HTTP ${reg.status} ${reg.text.slice(0, 200)}`)
  const gl = await api('POST', '/api/google-local/start', { body: { flow: 'login' } })
  expect(gl.status === 403 && gl.json?.code === 'LOCAL_MODE', 'Google no sirve para entrar', `HTTP ${gl.status} ${gl.text.slice(0, 200)}`)
  expect(!!key, 'la dirección de «confluo open» trae la clave de un solo uso', target.replace(/clave=.*/, 'clave=…'))
  const open = await api('POST', '/api/auth/local', { body: { key } })
  expect(open.status === 200, 'se abre sin usuario ni contraseña', `HTTP ${open.status} ${open.text.slice(0, 200)}`)
  const again = await api('POST', '/api/auth/local', { body: { key } })
  expect(again.status === 403, 'la clave ya usada no vuelve a servir', `HTTP ${again.status}`)
  const me = await api('GET', '/api/auth/me')
  expect(me.json?.user?.role === 'admin', 'quien usa el equipo es el dueño (administrador)', me.text.slice(0, 200))

  const vol = await api('POST', '/api/accounts/local', { body: { label: 'Disco de prueba', quotaGb: 1 } })
  expect(vol.status === 201 && vol.json?.id, 'crea un volumen local cifrado', `HTTP ${vol.status} ${vol.text.slice(0, 200)}`)
  const up = await api('POST', `/api/uploads?accountId=${encodeURIComponent(vol.json?.id ?? '')}`, {
    body: new TextEncoder().encode(CONTENT),
    headers: { 'X-File-Name': encodeURIComponent('Informe año 2026.txt'), 'Content-Type': 'text/plain' },
  })
  expect(up.status === 201 && up.json?.id, 'sube un archivo', `HTTP ${up.status} ${up.text.slice(0, 200)}`)
  fileId = up.json?.id

  // Google Drive como conexión (extensión): el rclone incluido pide permiso a Google, sin tocar la red.
  const g = await api('POST', '/api/google-local/start', { body: { flow: 'connect' } })
  expect(g.status === 200 && /^http:\/\/127\.0\.0\.1:53682\//.test(g.json?.url ?? ''), 'conectar Google Drive arranca con el rclone incluido', `HTTP ${g.status} ${g.text.slice(0, 300)}`)
  if (g.json?.url) {
    const r = await fetch(g.json.url, { redirect: 'manual' })
    const loc = r.headers.get('location') ?? ''
    expect(r.status >= 300 && r.status < 400 && loc.startsWith('https://accounts.google.com/'), 'y lleva a la página de permisos de Google', `HTTP ${r.status} ${loc.slice(0, 120)}`)
    const c = await api('POST', `/api/google-local/${g.json.id}/cancel`)
    expect(c.status === 200, 'cancela la conexión con Google', `HTTP ${c.status}`)
  }
} else if (mode === 'fresh') {
  const page = await api('GET', '/')
  expect(page.status === 200 && page.text.includes('<title>Confluo</title>'), 'la interfaz web carga', `HTTP ${page.status}`)
  const asset = page.text.match(/src="(\/assets\/[^"]+\.js)"/)?.[1]
  if (asset) {
    const js = await api('GET', asset)
    expect(js.status === 200 && js.text.length > 10_000, 'los archivos de la interfaz se sirven', `HTTP ${js.status}`)
  } else fail('los archivos de la interfaz se sirven', 'no hay <script src="/assets/...">')
  expect(me0.json?.server?.setup === true, 'pide crear la primera cuenta', JSON.stringify(me0.json?.server))

  const reg = await api('POST', '/api/auth/register', { body: { name: 'Ana García', email: EMAIL, password: PASSWORD } })
  expect(reg.status === 201, 'crea la primera cuenta desde este equipo (sin código)', `HTTP ${reg.status} ${reg.text.slice(0, 200)}`)
  const me = await api('GET', '/api/auth/me')
  expect(me.json?.user?.role === 'admin', 'la primera cuenta es administradora', me.text.slice(0, 200))

  const vol = await api('POST', '/api/accounts/local', { body: { label: 'Disco de prueba', quotaGb: 1 } })
  expect(vol.status === 201 && vol.json?.id, 'crea un volumen local cifrado', `HTTP ${vol.status} ${vol.text.slice(0, 200)}`)

  const up = await api('POST', `/api/uploads?accountId=${encodeURIComponent(vol.json?.id ?? '')}`, {
    body: new TextEncoder().encode(CONTENT),
    headers: { 'X-File-Name': encodeURIComponent('Informe año 2026.txt'), 'Content-Type': 'text/plain' },
  })
  expect(up.status === 201 && up.json?.id, 'sube un archivo', `HTTP ${up.status} ${up.text.slice(0, 200)}`)
  fileId = up.json?.id
  fs.writeFileSync(STATE, JSON.stringify({ fileId, accountId: vol.json?.id }))

  const list = await api('GET', '/api/browse')
  const listed = JSON.stringify(list.json ?? {}).includes('Informe año 2026.txt')
  expect(list.status === 200 && listed, 'el archivo aparece en el drive', `HTTP ${list.status}`)

  // Google sin Google Cloud: el rclone incluido arranca el inicio de sesión (sin tocar la red).
  const g = await api('POST', '/api/google-local/start', { body: { flow: 'login' } })
  expect(g.status === 200 && /^http:\/\/127\.0\.0\.1:53682\//.test(g.json?.url ?? ''), 'el rclone incluido inicia "Continuar con Google"', `HTTP ${g.status} ${g.text.slice(0, 300)}`)
  if (g.json?.url) {
    const r = await fetch(g.json.url, { redirect: 'manual' })
    const loc = r.headers.get('location') ?? ''
    expect(r.status >= 300 && r.status < 400 && loc.startsWith('https://accounts.google.com/'), 'y redirige a la página de Google', `HTTP ${r.status} ${loc.slice(0, 120)}`)
    const c = await api('POST', `/api/google-local/${g.json.id}/cancel`)
    expect(c.status === 200, 'cancela el inicio de sesión de Google', `HTTP ${c.status}`)
  }
} else {
  const login = await api('POST', '/api/auth/login', { body: { email: EMAIL, password: PASSWORD } })
  expect(login.status === 200, 'entra con la cuenta creada antes de reinstalar', `HTTP ${login.status} ${login.text.slice(0, 200)}`)
  fileId = JSON.parse(fs.readFileSync(STATE, 'utf8')).fileId
}

const dl = await api('GET', `/api/files/${encodeURIComponent(fileId)}/download`)
expect(dl.status === 200 && dl.text === CONTENT, 'descarga el archivo intacto (descifrado)', `HTTP ${dl.status}, ${dl.text.length} bytes`)
expect(/attachment/.test(dl.headers.get('content-disposition') ?? ''), 'la descarga llega como archivo adjunto', dl.headers.get('content-disposition'))

process.exit(failures ? 1 : 0)
