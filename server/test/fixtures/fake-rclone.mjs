// A tiny stand-in for rclone, used by the tests: Google Drive is a folder per account on disk.
// Usage: node fake-rclone.mjs <stateDir> <rclone args...>
import fs from 'node:fs'
import path from 'node:path'

const [state, cmd, ...rest] = process.argv.slice(2)
fs.appendFileSync(path.join(state, 'argv.log'), JSON.stringify([cmd, ...rest]) + '\n')
const flags = {}
const pos = []
for (let i = 0; i < rest.length; i++) {
  const a = rest[i]
  if (a.startsWith('--')) {
    const [k, v] = a.slice(2).split('=')
    if (v !== undefined) flags[k] = v
    else if (['config', 'size', 'offset', 'count'].includes(k)) flags[k] = rest[++i]
    else flags[k] = true
  } else if (a !== '-q') pos.push(a)
}
const GiB = 1024 ** 3
const fail = (msg) => { process.stderr.write(`2026/01/01 00:00:00 ERROR : ${msg}\n`); process.exit(1) }

if (cmd === 'version') { console.log('rclone v1.99-fake'); process.exit(0) }

if (cmd === 'authorize') {
  console.error('2026/01/01 00:00:00 NOTICE: Please go to the following link: http://127.0.0.1:53682/auth?state=fakeState123')
  const approve = path.join(state, 'approve')
  const timer = setInterval(() => {
    if (!fs.existsSync(approve)) return
    const token = fs.readFileSync(approve, 'utf8'); fs.rmSync(approve)
    clearInterval(timer)
    console.log('Paste the following into your remote machine --->')
    console.log(token)
    console.log('<---End paste')
    process.exit(0)
  }, 50)
  setTimeout(() => process.exit(1), 60_000)
} else {
  // Data commands: the account comes from the token in the environment, never from argv.
  const remoteSpec = pos[0] ?? ''
  const [remote, ...p] = remoteSpec.split(':')
  const rel = p.join(':')
  const token = process.env[`RCLONE_CONFIG_${remote.toUpperCase()}_TOKEN`]
  if (!token) fail('no token in environment')
  const acc = JSON.parse(token).access_token
  const shared = process.env[`RCLONE_CONFIG_${remote.toUpperCase()}_SHARED_WITH_ME`] === 'true'
  const root = path.join(state, acc, shared ? 'shared' : 'mydrive')
  fs.mkdirSync(root, { recursive: true })
  const full = path.join(root, rel)
  const entry = (name, f) => {
    const st = fs.statSync(f)
    const native = name.endsWith('.native')
    return { Path: name.replace(/\.native$/, ''), Name: name.replace(/\.native$/, ''), Size: st.isDirectory() || native ? (native ? -1 : -1) : st.size,
      MimeType: st.isDirectory() ? 'inode/directory' : native ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'application/octet-stream',
      ModTime: st.mtime.toISOString(), IsDir: st.isDirectory() }
  }
  const real = (f) => fs.existsSync(f) ? f : fs.existsSync(f + '.native') ? f + '.native' : null
  const used = () => { let n = 0; const walk = (d) => { for (const x of fs.readdirSync(d)) { const f = path.join(d, x); const s = fs.statSync(f); s.isDirectory() ? walk(f) : (n += s.size) } }; walk(path.join(state, acc, 'mydrive')); return n }
  switch (cmd) {
    case 'about': { const u = used(); console.log(JSON.stringify({ total: 15 * GiB, used: u, free: 15 * GiB - u })); break }
    case 'mkdir': fs.mkdirSync(full, { recursive: true }); break
    case 'lsjson': {
      const f = real(full)
      if (!f) fail('directory not found')
      if (flags.stat) { console.log(JSON.stringify(entry(path.basename(f), f))); break }
      const out = fs.readdirSync(f).map((x) => entry(x, path.join(f, x))).filter((e) => !flags['files-only'] || !e.IsDir)
      console.log(JSON.stringify(out)); break
    }
    case 'rcat': {
      fs.mkdirSync(path.dirname(full), { recursive: true })
      const chunks = []
      process.stdin.on('data', (c) => chunks.push(c))
      process.stdin.on('end', () => { fs.writeFileSync(full, Buffer.concat(chunks)); process.exit(0) })
      break
    }
    case 'cat': {
      const f = real(full)
      if (!f) fail('object not found')
      let buf = fs.readFileSync(f)
      if (f.endsWith('.native')) buf = Buffer.concat([Buffer.from('DOCX:'), buf])
      const off = Number(flags.offset ?? 0)
      const cnt = flags.count !== undefined ? Number(flags.count) : buf.length
      process.stdout.write(buf.subarray(off, off + cnt)); break
    }
    case 'deletefile': {
      const f = real(full)
      if (!f) fail('object not found')
      if (flags['drive-use-trash'] === 'true') {
        const t = path.join(state, acc, 'trash'); fs.mkdirSync(t, { recursive: true }); fs.renameSync(f, path.join(t, path.basename(f)))
      } else fs.rmSync(f)
      break
    }
    default: fail(`unknown command ${cmd}`)
  }
}
