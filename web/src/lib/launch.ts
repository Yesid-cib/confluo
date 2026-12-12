/**
 * Local mode: the "confluo" launcher opens the app with a one-time key in the address (#clave=…).
 * It leaves the address bar at once (before anything else reads the address) and stays only in
 * memory until it is exchanged for a session.
 */
const found = /^#(?:.*&)?clave=([A-Za-z0-9_-]{20,200})(?:&|$)/.exec(window.location.hash)
let key: string | null = found ? found[1] : null
if (found) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)

/** The key the app was opened with; only the first call gets it. */
export function takeLaunchKey() {
  const k = key
  key = null
  return k
}
