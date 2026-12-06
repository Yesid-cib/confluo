import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from './api'
import type { ServerInfo, User } from './types'

/* ---------- Session ---------- */

interface Session { user: User | null; server: ServerInfo | null; loading: boolean; refresh: () => Promise<void>; logout: () => Promise<void> }
const SessionCtx = createContext<Session>(null as unknown as Session)

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ user: User | null; server: ServerInfo | null; loading: boolean }>({ user: null, server: null, loading: true })
  const refresh = useCallback(async () => {
    const me = await api.get<{ user: User | null; server: ServerInfo }>('/auth/me').catch(() => ({ user: null, server: null }))
    setState({ user: me.user, server: me.server, loading: false })
  }, [])
  const logout = useCallback(async () => {
    await api.post('/auth/logout').catch(() => undefined)
    setState((s) => ({ ...s, user: null }))
  }, [])
  useEffect(() => {
    refresh()
    const onUnauthorized = () => setState((s) => ({ ...s, user: null }))
    window.addEventListener('confluo:unauthorized', onUnauthorized)
    return () => window.removeEventListener('confluo:unauthorized', onUnauthorized)
  }, [refresh])
  return <SessionCtx.Provider value={{ ...state, refresh, logout }}>{children}</SessionCtx.Provider>
}
export const useSession = () => useContext(SessionCtx)

/* ---------- Toasts ---------- */

interface Toast { id: number; text: string; tone: 'ok' | 'error' | 'info'; action?: { label: string; run: () => void } }
const ToastCtx = createContext<(text: string, tone?: Toast['tone'], action?: Toast['action']) => void>(() => undefined)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const seq = useRef(0)
  const push = useCallback((text: string, tone: Toast['tone'] = 'ok', action?: Toast['action']) => {
    const id = ++seq.current
    setToasts((t) => [...t.slice(-3), { id, text, tone, action }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'error' ? 7000 : 4000)
  }, [])
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`}>
            <span>{t.text}</span>
            {t.action && <button className="link" onClick={() => { t.action!.run(); setToasts((x) => x.filter((y) => y.id !== t.id)) }}>{t.action.label}</button>}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  )
}
export const useToast = () => useContext(ToastCtx)

/* ---------- Theme ---------- */

export function useTheme() {
  const [theme, setTheme] = useState<'light' | 'dark'>(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset.theme = next
    localStorage.setItem('confluo.theme', next)
    setTheme(next)
  }
  return { theme, toggle }
}

/* ---------- Data refresh bus ---------- */

/** Pages subscribe to this to reload after uploads or changes made elsewhere. */
export const bus = {
  emit: () => window.dispatchEvent(new Event('confluo:changed')),
  on: (fn: () => void) => {
    window.addEventListener('confluo:changed', fn)
    return () => window.removeEventListener('confluo:changed', fn)
  },
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data: T | null; error: Error | null; loading: boolean }>({ data: null, error: null, loading: true })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let alive = true
    setState((s) => ({ ...s, loading: true }))
    fn().then(
      (data) => alive && setState({ data, error: null, loading: false }),
      (error) => alive && setState((s) => ({ data: s.data, error, loading: false })),
    )
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick])
  useEffect(() => bus.on(() => setTick((t) => t + 1)), [])
  return { ...state, reload: () => setTick((t) => t + 1) }
}
