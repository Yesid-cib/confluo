// Escribe el changelog del .deb (changelog.Debian) a partir del %changelog de confluo.spec, para que
// el historial de versiones esté en un solo sitio.
// Uso: node packaging/debian/changelog.mjs packaging/fedora/confluo.spec > changelog.Debian
import fs from 'node:fs'

const spec = fs.readFileSync(process.argv[2], 'utf8')
const start = spec.indexOf('\n%changelog\n')
if (start < 0) throw new Error('confluo.spec no tiene %changelog')

const entries = []
for (const line of spec.slice(start + 12).split('\n')) {
  const head = line.match(/^\* (\w{3}) (\w{3}) (\d{2}) (\d{4}) (.+?) - (\S+)$/)
  if (head) {
    const [, dow, mon, day, year, who, version] = head
    entries.push({ version, who, date: `${dow}, ${day} ${mon} ${year} 00:00:00 +0000`, items: [] })
  } else if (entries.length && line.startsWith('- ')) {
    entries.at(-1).items.push(line.slice(2).trim())
  } else if (entries.length && /^\s+\S/.test(line) && entries.at(-1).items.length) {
    entries.at(-1).items[entries.at(-1).items.length - 1] += ` ${line.trim()}`
  }
}
if (!entries.length) throw new Error('el %changelog de confluo.spec está vacío')

// Debian exige que cada entrada sea posterior a la anterior, y el %changelog solo trae el día: las
// versiones del mismo día se separan por horas (la más antigua a las 00:00, la siguiente a la 01:00…).
const sameDay = new Map()
for (const e of [...entries].reverse()) {
  const n = sameDay.get(e.date) ?? 0
  sameDay.set(e.date, n + 1)
  e.date = e.date.replace('00:00:00', `${String(n).padStart(2, '0')}:00:00`)
}

// Líneas de 78 caracteres como mucho, con la sangría de Debian.
function wrap(text, width) {
  const lines = []
  let cur = ''
  for (const word of text.split(/\s+/)) {
    if (cur && cur.length + 1 + word.length > width) { lines.push(cur); cur = word } else cur = cur ? `${cur} ${word}` : word
  }
  if (cur) lines.push(cur)
  return lines
}

const out = entries.map((e) => [
  `confluo (${e.version}) unstable; urgency=medium`,
  '',
  ...e.items.flatMap((item) => wrap(item, 74).map((l, i) => (i ? '    ' : '  * ') + l)),
  '',
  ` -- ${e.who}  ${e.date}`,
].join('\n'))
process.stdout.write(`${out.join('\n\n')}\n`)
