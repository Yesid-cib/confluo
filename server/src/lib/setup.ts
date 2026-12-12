/**
 * First-run protection. Until the first account exists, whoever reaches the server could register
 * and become its administrator. From this same device that is fine (it is the person installing it),
 * but from anywhere else a one-time setup code is required. The code is printed in the server log
 * and stored in DATA_DIR/.setup-code (readable only by the server's OS user), and it is erased as soon
 * as the first account is created.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { config } from '../config.js'

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // 32 symbols, no 0/O or 1/I look-alikes
const file = () => path.join(config.dataDir, '.setup-code')
let cached: string | null = null

/** "K7MQ-2XD9-P4HA-…": 16 symbols = 80 bits, far beyond online guessing. */
export function setupCode() {
  if (cached) return cached
  try {
    const stored = fs.readFileSync(file(), 'utf8').trim()
    if (/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/.test(stored)) return (cached = stored)
  } catch { /* not created yet */ }
  const raw = Array.from({ length: 16 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('')
  cached = raw.match(/.{4}/g)!.join('-')
  fs.writeFileSync(file(), `${cached}\n`, { mode: 0o600 })
  return cached
}

/** Spaces, dashes and letter case do not matter; compared in constant time. */
export function checkSetupCode(input: unknown) {
  if (typeof input !== 'string' || input.length > 64) return false
  const want = Buffer.from(setupCode().replace(/-/g, ''))
  const got = Buffer.from(input.toUpperCase().replace(/[\s-]/g, ''))
  return got.length === want.length && crypto.timingSafeEqual(got, want)
}

/** Called once the first account exists: the code can never be used again. */
export function clearSetupCode() {
  cached = null
  fs.rmSync(file(), { force: true })
}

export function announceSetupCode(port: number) {
  const code = setupCode()
  console.log([
    '',
    '[setup] Todavía no hay ninguna cuenta. La primera será la del administrador.',
    `[setup]   · Desde este mismo equipo (http://localhost:${port}) puedes crearla directamente.`,
    `[setup]   · Desde otro equipo te pedirá este código de configuración: ${code}`,
    `[setup]     (también está en ${file()})`,
    '[setup] No compartas el código: quien lo tenga puede convertirse en administrador.',
    '',
  ].join('\n'))
}
