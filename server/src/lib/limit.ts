import net from 'node:net'

/**
 * Small in-memory fixed-window rate limiter. Entries expire on their own, so the map stays bounded
 * by the number of distinct keys seen within one window.
 */
export class RateLimiter {
  private hits = new Map<string, { n: number; until: number }>()
  constructor(private max: number, private windowMs: number) {
    setInterval(() => this.sweep(), Math.min(windowMs, 60_000)).unref()
  }
  /** True when the key is currently blocked. */
  blocked(key: string) {
    const e = this.hits.get(key)
    return !!e && e.until > Date.now() && e.n >= this.max
  }
  hit(key: string) {
    const e = this.hits.get(key)
    if (!e || e.until <= Date.now()) this.hits.set(key, { n: 1, until: Date.now() + this.windowMs })
    else e.n++
  }
  reset(key: string) { this.hits.delete(key) }
  private sweep() {
    const t = Date.now()
    for (const [k, e] of this.hits) if (e.until <= t) this.hits.delete(k)
  }
}

/**
 * The key rate limits count a client under. An IPv6 user normally gets a whole /64 network (2^64
 * addresses) and can switch address at will, so all of it counts as one client; IPv4-mapped IPv6
 * addresses count as the IPv4 address.
 */
export function clientKey(ip: string | undefined | null) {
  let a = String(ip ?? '').trim().toLowerCase()
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a)
  if (mapped) return mapped[1]
  a = a.replace(/%.*$/, '') // zone id (fe80::1%eth0)
  if (!net.isIPv6(a)) return a || 'unknown'
  return `${expandIPv6(a).slice(0, 4).join(':')}::/64`
}

/** "2001:db8::1" → ["2001","db8","0","0","0","0","0","1"] (eight groups, no leading zeros). */
function expandIPv6(a: string) {
  const ipv4Tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a)
  if (ipv4Tail) {
    const [, b1, b2, b3, b4] = ipv4Tail.map(Number)
    a = a.slice(0, ipv4Tail.index) + `${((b1 << 8) | b2).toString(16)}:${((b3 << 8) | b4).toString(16)}`
  }
  const [head, tail] = a.includes('::') ? a.split('::') : [a, undefined]
  const h = head ? head.split(':') : []
  const t = tail === undefined ? [] : tail ? tail.split(':') : []
  const groups = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t]
  return groups.map((g) => parseInt(g || '0', 16).toString(16))
}

/** Deletes expired entries of a Map<string, { expires: number }> every minute. */
export function sweepEvery<T extends { expires: number }>(map: Map<string, T>) {
  setInterval(() => {
    const t = Date.now()
    for (const [k, v] of map) if (v.expires <= t) map.delete(k)
  }, 60_000).unref()
}
