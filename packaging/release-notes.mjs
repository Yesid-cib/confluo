// Escribe las notas de una versión de Confluo para GitHub a partir de lo que de verdad se construyó y
// probó: el %changelog de packaging/fedora/confluo.spec, los registros de packaging/test/run.sh
// (build/test/*.log), el de lintian (build/test/lintian.txt) y dist/SHA256SUMS.
// Uso: node packaging/release-notes.mjs [--body notas-actuales.md] > notas.md
//   --body: lo que ya tenía escrito la versión en GitHub. Se conserva lo que haya encima de la marca
//   <!-- confluo:paquetes --> (o todo, si no hay notas generadas), y lo de debajo se vuelve a generar.
// Variables opcionales: GITHUB_SERVER_URL, GITHUB_REPOSITORY y GITHUB_RUN_ID (enlace a la ejecución),
// ATTESTED=true (los archivos tienen atestación de procedencia) y REPRODUCED=true|false (si el .tar.gz
// construido coincide con la suma del PKGBUILD del repositorio).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const exists = (p) => fs.existsSync(path.join(ROOT, p))
export const MARK = '<!-- confluo:paquetes -->'

// ---- Lo que hay que contar ----
const version = JSON.parse(read('package.json')).version
const repo = process.env.GITHUB_REPOSITORY || 'Yesid-cib/confluo'
const server = process.env.GITHUB_SERVER_URL || 'https://github.com'
const repoUrl = `${server}/${repo}`

function changelog() {
  const spec = read('packaging/fedora/confluo.spec')
  const start = spec.indexOf('\n%changelog\n')
  if (start < 0) throw new Error('confluo.spec no tiene %changelog')
  let entry = null
  for (const line of spec.slice(start + 12).split('\n')) {
    const head = line.match(/^\* \w{3} \w{3} \d{2} \d{4} .+? - (\S+)-\d+$/)
    if (head) { if (entry) break; entry = { version: head[1], items: [] }; continue }
    if (!entry) continue
    if (line.startsWith('- ')) entry.items.push(line.slice(2).trim())
    else if (/^\s+\S/.test(line) && entry.items.length) entry.items[entry.items.length - 1] += ` ${line.trim()}`
  }
  if (!entry) throw new Error('el %changelog de confluo.spec está vacío')
  if (entry.version !== version) {
    throw new Error(`la última entrada del %changelog es de la ${entry.version}, no de la ${version} de package.json`)
  }
  return entry.items
}

function pinned(name) {
  const m = read('packaging/build.sh').match(new RegExp(`^${name}="\\$\\{${name}:-v([^}]+)\\}"`, 'm'))
  if (!m) throw new Error(`no encuentro ${name} en packaging/build.sh`)
  return m[1]
}

function sums() {
  if (!exists('dist/SHA256SUMS')) throw new Error('falta dist/SHA256SUMS: ejecuta antes packaging/build.sh')
  const lines = read('dist/SHA256SUMS').trim().split('\n').filter(Boolean)
  return { lines, files: new Set(lines.map((l) => l.split(/\s+\*?/)[1])) }
}

const KIND = { rpm: '.rpm', deb: '.deb', apt: '.deb (con apt)', arch: '.pkg.tar.zst', tgz: 'portable (.tar.gz)' }
function tests() {
  // En el orden de packaging/test/run.sh; después, cualquier otro registro que haya.
  const names = (read('packaging/test/run.sh').match(/^NAMES=\(([^)]*)\)/m)?.[1] ?? '').trim().split(/\s+/)
  const dir = 'build/test'
  const logs = exists(dir) ? fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.log')) : []
  const ordered = [...names.map((n) => `${n}.log`).filter((f) => logs.includes(f)), ...logs.filter((f) => !names.includes(f.slice(0, -4))).sort()]
  return ordered.map((f) => {
    const m = read(`${dir}/${f}`).match(/^=== RESULTADO (.+) \((\w+)\): (\d+) correctas, (\d+) fallidas$/m)
    if (!m) return { name: f.slice(0, -4), kind: '?', pass: 0, fail: 1, unfinished: true }
    return { name: m[1].replace(/ \(Container Image\)$/, ''), kind: m[2], pass: Number(m[3]), fail: Number(m[4]) }
  })
}

function lintian() {
  if (!exists('build/test/lintian.txt')) return null
  const lines = read('build/test/lintian.txt').split('\n')
  return { errors: lines.filter((l) => l.startsWith('E: ')).length, warnings: lines.filter((l) => l.startsWith('W: ')).length }
}

// ---- Las notas ----
export function generate() {
  const items = changelog()
  const node = pinned('NODE_VERSION')
  const rclone = pinned('RCLONE_VERSION')
  const { lines: sumLines, files } = sums()
  const results = tests()
  const lint = lintian()
  const v = version
  const out = []

  out.push(`Paquetes listos para instalar en Linux. Cada uno trae su propio **Node.js ${node}** y **rclone ${rclone}** (para Google Drive sin Google Cloud): no hace falta instalar nada más y no se recorta ninguna función. Es el mismo Confluo en todas las distribuciones.`)

  out.push('', '## Descarga e instala', '', '| Distribución | Archivo | Orden |', '|---|---|---|')
  const rows = [
    [`confluo-${v}-1.x86_64.rpm`, '**Fedora**', `sudo dnf install ./confluo-${v}-1.x86_64.rpm`],
    [`confluo_${v}-1_amd64.deb`, '**Ubuntu** y **Debian** (también Linux Mint, Pop!_OS…)', `sudo apt install ./confluo_${v}-1_amd64.deb`],
    [`confluo-${v}-1-x86_64.pkg.tar.zst`, '**Arch Linux** (también Manjaro, EndeavourOS…)', `sudo pacman -U confluo-${v}-1-x86_64.pkg.tar.zst`],
    [`confluo-${v}-linux-x64.tar.gz`, 'Cualquier otra con systemd', `tar -xzf confluo-${v}-linux-x64.tar.gz && sudo ./confluo-${v}/install.sh`],
  ]
  for (const [file, distro, cmd] of rows) if (files.has(file)) out.push(`| ${distro} | \`${file}\` | \`${cmd}\` |`)

  out.push('', `Después, ábrelo desde el menú de aplicaciones («Confluo») o con la orden \`confluo\`: se abre en http://localhost:8484, sin usuario ni contraseña y solo desde tu equipo. Para guardar en Google Drive, conéctalo en **Almacenamiento → Google Drive**: Google pide permiso solo en ese momento. Para usarlo desde toda la red, con cuentas: \`sudo systemctl enable --now confluo\` (puerto 8080). Todo está explicado en \`man confluo\` y en el [README](${repoUrl}#linux-paquetes-listos-para-instalar-fedora-ubuntu-debian-y-arch).`)
  out.push('')
  out.push('- **Comprobar la descarga**: guarda `SHA256SUMS` en la misma carpeta y ejecuta `sha256sum -c SHA256SUMS --ignore-missing` (debe decir `OK`). Los paquetes no llevan firma OpenPGP, así que en Fedora `dnf` avisa con «skipped OpenPGP checks»: es lo esperado.')
  if (process.env.ATTESTED === 'true') {
    const example = [...files].find((f) => f.endsWith('.rpm')) ?? [...files][0]
    out.push(`- **Comprobar que lo construyó GitHub**: cada archivo tiene una atestación de procedencia. \`gh attestation verify ${example} --repo ${repo}\` confirma que salió de este repositorio y de su workflow de paquetes, y no de otro sitio.`)
  }
  if (files.has('PKGBUILD')) out.push('- **Arch**: también puedes construirlo tú con `PKGBUILD` y `confluo.install` de esta página: `makepkg -si`.')
  out.push('- **Actualizar** es instalar el paquete nuevo igual: se conservan los datos y los ajustes. **Desinstalar** (`dnf remove`, `apt remove`, `pacman -R`) nunca borra tus datos.')

  out.push('', '## Probado', '')
  const run = process.env.GITHUB_RUN_ID ? `${repoUrl}/actions/runs/${process.env.GITHUB_RUN_ID}` : null
  if (results.length) {
    const fails = results.reduce((n, r) => n + r.fail, 0)
    const where = run ? `Construido y probado por GitHub Actions ([registro de la ejecución](${run})). ` : ''
    out.push(`${where}Cada paquete se instaló en un sistema limpio y sin red, con **${fails} ${fails === 1 ? 'fallo' : 'fallos'}** en total:`)
    out.push('', '| Sistema | Paquete | Comprobaciones |', '|---|---|---|')
    for (const r of results) {
      out.push(r.unfinished ? `| ${r.name} | — | **no terminó** |` : `| ${r.name} | ${KIND[r.kind] ?? r.kind} | ${r.pass} correctas, ${r.fail} fallidas |`)
    }
    out.push('', 'En cada uno se comprueba:')
    out.push('- el servicio del sistema, sin root, y su primera cuenta;')
    out.push('- el modo escritorio sin usuario ni contraseña, y que otro usuario del mismo equipo no pueda entrar;')
    out.push('- la subida y la descarga, con el archivo cifrado en el disco;')
    out.push('- Google con el rclone incluido: «Continuar con Google» en el servicio y conectar Google Drive en el escritorio;')
    out.push('- la reinstalación y la desinstalación, conservando los datos.')
  } else if (run) {
    out.push(`Construido por GitHub Actions ([registro de la ejecución](${run})).`)
  }
  const extra = []
  if (lint) {
    extra.push(lint.errors + lint.warnings === 0
      ? 'El .deb pasa lintian, el revisor de paquetes de Debian, sin errores ni avisos.'
      : `lintian, el revisor de paquetes de Debian, da ${lint.errors} errores y ${lint.warnings} avisos.`)
  }
  if (process.env.REPRODUCED === 'true') extra.push('La construcción es reproducible: el .tar.gz que construyó GitHub es idéntico, byte a byte, al de la suma del PKGBUILD del repositorio.')
  else if (process.env.REPRODUCED !== 'false') extra.push('La construcción es reproducible: el mismo código da exactamente los mismos archivos.')
  extra.push('Cómo repetirlo: `packaging/test/run.sh`.')
  out.push('', extra.join(' '))

  out.push('', `## Novedades de la ${v}`, '', ...items.map((i) => `- ${i}`))
  out.push('', `Detalles de seguridad en [SECURITY-REPORT.md](${repoUrl}/blob/main/SECURITY-REPORT.md).`)
  out.push('', '## Sumas SHA-256', '', '```', ...sumLines, '```')
  return out.join('\n')
}

// Lo que ya había escrito en la versión: se queda lo de encima de la marca.
export function keepUserText(body) {
  let b = String(body ?? '').replace(/\r\n?/g, '\n')
  const at = b.indexOf(MARK)
  if (at >= 0) b = b.slice(0, at)
  else if (b.includes('## Sumas SHA-256')) {
    // Notas generadas pegadas a mano (sin la marca): se rehacen, y se conserva lo que hubiera antes.
    const start = b.indexOf('Paquetes listos para instalar en Linux')
    b = start >= 0 ? b.slice(0, start) : ''
  }
  return b.trim()
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--body')
  const user = i > 0 ? keepUserText(fs.readFileSync(process.argv[i + 1], 'utf8')) : ''
  process.stdout.write(`${user ? `${user}\n\n` : ''}${MARK}\n${generate()}\n`)
}
