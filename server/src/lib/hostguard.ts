/**
 * DNS-rebinding protection. A malicious web page can make its own domain resolve to this server's
 * address (127.0.0.1 or a LAN IP) and then talk to Confluo from the victim's browser as if it were the
 * same site. The browser still sends that domain in the Host header, so only requests addressed to a
 * name this server is known by are answered; everything else gets "421 Misdirected Request".
 *
 * Always accepted: localhost (and *.localhost), IP addresses, this device's own host name (and
 * <name>.local), the host of PUBLIC_URL and the names in ALLOWED_HOSTS (comma separated, "*.example.com"
 * for subdomains, or "*" to switch the check off).
 */
import net from 'node:net'
import os from 'node:os'
import type { NextFunction, Request, Response } from 'express'
import { config } from '../config.js'

/** "Example.com:8080" → "example.com", "[::1]:80" → "::1", trailing dot removed. Null when malformed. */
export function hostnameOf(value: string | undefined | null): string | null {
  const v = String(value ?? '').trim().toLowerCase()
  if (!v) return null
  let host: string
  if (v.startsWith('[')) {
    const end = v.indexOf(']')
    if (end < 0) return null
    host = v.slice(1, end)
    const rest = v.slice(end + 1)
    if (rest && !/^:\d{1,5}$/.test(rest)) return null
  } else {
    const parts = v.split(':')
    if (parts.length > 2) return null
    if (parts.length === 2 && !/^\d{1,5}$/.test(parts[1])) return null
    host = parts[0]
  }
  host = host.replace(/\.$/, '')
  if (!host || !/^[a-z0-9._:%-]+$/.test(host)) return null
  return host
}

export const isLoopbackName = (host: string) =>
  host === 'localhost' || host.endsWith('.localhost') || host === '::1' || (net.isIPv4(host) && host.startsWith('127.'))

function ownNames() {
  const out = new Set<string>()
  const full = os.hostname().toLowerCase().replace(/\.$/, '')
  if (full) {
    out.add(full)
    const short = full.split('.')[0]
    out.add(short)
    out.add(`${short}.local`)
  }
  return out
}

let allowAll = false
const exact = new Set<string>()
const suffixes: string[] = []

/** Rebuilt from the environment (tests change ALLOWED_HOSTS between cases). */
export function loadAllowedHosts() {
  allowAll = false
  exact.clear()
  suffixes.length = 0
  for (const n of ownNames()) exact.add(n)
  const pub = hostnameOf((() => { try { return new URL(config.publicUrl).host } catch { return '' } })())
  if (pub) exact.add(pub)
  for (const raw of (process.env.ALLOWED_HOSTS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    if (raw === '*') { allowAll = true; continue }
    if (raw.startsWith('*.')) { const s = hostnameOf(raw.slice(2)); if (s) suffixes.push(`.${s}`); continue }
    const h = hostnameOf(raw.replace(/^https?:\/\//, '').split('/')[0])
    if (h) exact.add(h)
  }
}
loadAllowedHosts()

export function isAllowedHost(host: string | null) {
  if (allowAll) return true
  if (host === null) return false
  if (net.isIP(host) || isLoopbackName(host)) return true
  return exact.has(host) || suffixes.some((s) => host.endsWith(s))
}

/** Headers that reverse proxies, tunnels and CDNs add: a request carrying any of them came from elsewhere. */
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'forwarded', 'via', 'cf-connecting-ip', 'true-client-ip', 'x-client-ip']

/**
 * True only for a browser on this same device: loopback connection, addressed to a loopback name, not
 * relayed by a proxy (they add forwarding headers; nginx's bare default speaks HTTP/1.0, which no
 * browser uses). Grants Google sign-in through rclone and creating the first account without a code.
 */
export function isOnDevice(req: Request) {
  const addr = req.socket.remoteAddress ?? ''
  if (addr !== '127.0.0.1' && addr !== '::1' && addr !== '::ffff:127.0.0.1') return false
  if (req.httpVersionMajor < 1 || (req.httpVersionMajor === 1 && req.httpVersionMinor < 1)) return false
  if (PROXY_HEADERS.some((h) => req.headers[h] !== undefined)) return false
  const host = hostnameOf(req.headers.host)
  return host !== null && isLoopbackName(host)
}

const warned = new Set<string>()

export function hostGuard(req: Request, res: Response, next: NextFunction) {
  const raw = req.headers.host
  // HTTP/1.0 clients may omit Host; a browser never does, so there is nothing to rebind.
  if (raw === undefined) return next()
  const host = hostnameOf(raw)
  // Behind a trusted proxy the name the browser used may arrive in X-Forwarded-Host instead.
  const forwarded = req.headers['x-forwarded-host'] !== undefined && req.app.get('trust proxy fn')?.(req.socket.remoteAddress, 0)
    ? hostnameOf(String(req.headers['x-forwarded-host']).split(',')[0])
    : undefined
  if (isAllowedHost(host) && (forwarded === undefined || isAllowedHost(forwarded))) return next()
  const name = (forwarded === undefined ? host : forwarded) ?? String(raw).slice(0, 100)
  if (warned.size < 100 && !warned.has(name)) {
    warned.add(name)
    console.warn(`[security] Refused a request for unknown host "${name}". If that name is yours, add it to ALLOWED_HOSTS (or PUBLIC_URL).`)
  }
  res.status(421)
  if (req.path.startsWith('/api/')) return res.json({ code: 'UNKNOWN_HOST', message: 'This server does not answer to that host name' })
  res.type('text').send(
    `Confluo no reconoce el nombre «${name}».\nSi es la dirección de tu servidor, añádela a ALLOWED_HOSTS (o PUBLIC_URL) y reinicia Confluo.\n\n` +
    `Confluo does not answer to "${name}". If it is your server's address, add it to ALLOWED_HOSTS (or PUBLIC_URL) and restart.\n`,
  )
}
