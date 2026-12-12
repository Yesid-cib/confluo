import dns from 'node:dns/promises'
import dnsCb from 'node:dns'
import net from 'node:net'
import { HttpError } from './http.js'

/** Addresses a user-supplied endpoint must never reach: loopback, private, link-local (cloud metadata), etc. */
const blocked = new net.BlockList()
for (const [addr, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(addr, prefix, 'ipv4')
// IPv4-compatible (::a.b.c.d), NAT64, 6to4 and Teredo addresses can all carry an internal IPv4 address.
for (const [addr, prefix] of [
  ['::', 96], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['64:ff9b:1::', 48],
  ['100::', 64], ['2001::', 32], ['2002::', 16],
] as const) {
  blocked.addSubnet(addr, prefix, 'ipv6')
}

export function isPrivateAddress(ip: string) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  if (mapped) ip = mapped[1]
  return blocked.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4')
}

/**
 * Rejects URLs whose host is or resolves to an internal address (SSRF protection).
 * Administrators may point accounts at internal services (e.g. a MinIO on the LAN) on purpose.
 */
export async function assertPublicEndpoint(raw: string, isAdmin: boolean) {
  let url: URL
  try { url = new URL(raw) } catch { throw new HttpError(400, 'VALIDATION', 'Invalid URL') }
  if (!['http:', 'https:'].includes(url.protocol)) throw new HttpError(400, 'VALIDATION', 'URL must start with http(s)://')
  if (url.username || url.password) throw new HttpError(400, 'VALIDATION', 'Put credentials in their own fields, not in the URL')
  if (isAdmin) return
  const host = url.hostname.replace(/^\[|\]$/g, '')
  let addrs: string[]
  try {
    addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address)
  } catch {
    throw new HttpError(400, 'CONNECTION_FAILED', `Could not resolve ${host}`)
  }
  if (!addrs.length || addrs.some(isPrivateAddress)) {
    throw new HttpError(400, 'PRIVATE_ENDPOINT', 'This address points to a private or internal network. Ask an administrator to add it.')
  }
}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | dnsCb.LookupAddress[], family?: number) => void

/**
 * DNS lookup for outgoing connections that refuses internal addresses. Used as the socket's `lookup`,
 * so the check runs on the exact address being connected to, every time: a host that resolved to a
 * public IP when the account was added cannot later be switched to an internal one (DNS rebinding).
 */
export function guardedLookup(hostname: string, options: dnsCb.LookupOptions | number | LookupCb, cb?: LookupCb) {
  const callback = (typeof options === 'function' ? options : cb) as LookupCb
  const opts: dnsCb.LookupOptions = typeof options === 'object' ? options : typeof options === 'number' ? { family: options } : {}
  dnsCb.lookup(hostname, { ...opts, all: true }, (err, addrs) => {
    if (err) return callback(err, opts.all ? [] : '', 0)
    const bad = addrs.find((a) => isPrivateAddress(a.address))
    if (bad || !addrs.length) {
      const e: NodeJS.ErrnoException = new Error(`Blocked connection to internal address ${bad?.address ?? hostname}`)
      e.code = 'EPRIVATE'
      return callback(e, opts.all ? [] : '', 0)
    }
    if (opts.all) callback(null, addrs)
    else callback(null, addrs[0].address, addrs[0].family)
  })
}
