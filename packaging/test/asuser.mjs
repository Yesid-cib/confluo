// Ejecuta una orden como otro usuario (uid, gid y sin grupos extra, como User= de systemd), con el
// entorno y la umask de quien lo llama. Para contenedores sin setpriv ni runuser (Fedora mínimo).
// Uso: node asuser.mjs USUARIO ORDEN [ARGUMENTOS...]
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'

const [user, cmd, ...args] = process.argv.slice(2)
const entry = fs.readFileSync('/etc/passwd', 'utf8').split('\n').find((l) => l.startsWith(`${user}:`))
if (!entry) { console.error(`asuser: no existe el usuario ${user}`); process.exit(2) }
const [, , uid, gid] = entry.split(':')
const r = spawnSync(cmd, args, { uid: Number(uid), gid: Number(gid), stdio: 'inherit', env: process.env })
if (r.error) { console.error(`asuser: ${r.error.message}`); process.exit(2) }
process.exit(r.status ?? 1)
