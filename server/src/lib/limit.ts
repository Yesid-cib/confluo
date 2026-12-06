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

/** Deletes expired entries of a Map<string, { expires: number }> every minute. */
export function sweepEvery<T extends { expires: number }>(map: Map<string, T>) {
  setInterval(() => {
    const t = Date.now()
    for (const [k, v] of map) if (v.expires <= t) map.delete(k)
  }, 60_000).unref()
}
