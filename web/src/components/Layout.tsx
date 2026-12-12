import { useEffect, useRef, useState, type FormEvent } from 'react'
import { NavLink, Outlet, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Activity, Clock, Copy, Database, FolderOpen, KeyRound, Languages, LogOut, Menu, Moon, Search, Settings, Share2, SlidersHorizontal, Star, Sun, Trash2, X } from 'lucide-react'
import { api } from '../lib/api'
import { useAsync, useSession, useTheme } from '../lib/app'
import { bytes } from '../lib/format'
import { useI18n } from '../lib/i18n'
import type { Account, Summary } from '../lib/types'
import { UploadPanel } from './UploadPanel'
import { Bar } from './ui'

export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <rect width="64" height="64" rx="16" style={{ fill: 'var(--ink)' }} />
      <path d="M14 22c8 0 10 10 18 10s10-10 18-10M14 32c8 0 10 10 18 10s10-10 18-10" style={{ stroke: 'var(--on-ink)' }} strokeWidth="5" fill="none" strokeLinecap="round" />
    </svg>
  )
}

export function Layout() {
  const { t, lang, setLang } = useI18n()
  const { user, server, logout } = useSession()
  const { theme, toggle } = useTheme()
  const [open, setOpen] = useState(false)
  const loc = useLocation()
  useEffect(() => setOpen(false), [loc.pathname, loc.search])
  const summary = useAsync(() => api.get<Summary>('/storage/summary'), [])
  const s = summary.data

  const nav = [
    { to: '/', icon: FolderOpen, label: t('Mi unidad'), end: true },
    { to: '/recent', icon: Clock, label: t('Recientes') },
    { to: '/starred', icon: Star, label: t('Destacados') },
    { to: '/shared', icon: Share2, label: t('Compartido') },
    { to: '/trash', icon: Trash2, label: t('Papelera') },
  ]
  const nav2 = [
    { to: '/storage', icon: Database, label: t('Almacenamiento') },
    { to: '/duplicates', icon: Copy, label: t('Duplicados') },
    { to: '/activity', icon: Activity, label: t('Actividad') },
    { to: '/developers', icon: KeyRound, label: t('API') },
    { to: '/settings', icon: Settings, label: t('Ajustes') },
  ]

  return (
    <div className={`shell ${open ? 'nav-open' : ''}`}>
      <aside className="sidebar">
        <div className="brand"><Logo /> <span>Confluo</span><button className="icon-btn only-mobile push" onClick={() => setOpen(false)}><X size={18} /></button></div>
        <nav className="nav">
          {nav.map((n) => <NavLink key={n.to} to={n.to} end={n.end}><n.icon size={18} /> {n.label}</NavLink>)}
          <div className="nav-sep" />
          {nav2.map((n) => <NavLink key={n.to} to={n.to}><n.icon size={18} /> {n.label}</NavLink>)}
        </nav>
        <NavLink to="/storage" className="side-storage">
          <div className="small"><b>{bytes(s?.usedBytes ?? 0)}</b> <span className="muted">{t('de')} {s?.totalBytes === null ? '∞' : bytes(s?.totalBytes ?? 0)}</span></div>
          <Bar used={s?.usedBytes ?? 0} total={s?.totalBytes ?? null} />
          <div className="small muted">{t('{n} cuentas conectadas', { n: s?.accountCount ?? 0 })}</div>
        </NavLink>
      </aside>
      <div className="backdrop only-mobile" onClick={() => setOpen(false)} />
      <div className="main">
        <header className="topbar">
          <button className="icon-btn only-mobile" onClick={() => setOpen(true)} aria-label="Menu"><Menu size={20} /></button>
          <SearchBox />
          <div className="top-actions">
            <button className="icon-btn lang-btn" onClick={() => setLang(lang === 'es' ? 'en' : 'es')} title={t('Idioma')}><Languages size={18} /><span className="lang-tag">{lang.toUpperCase()}</span></button>
            <button className="icon-btn" onClick={toggle} title={t('Tema')}>{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</button>
            {/* On this computer (local mode) nobody signs in or out. */}
            {!server?.local && (
              <div className="user-chip" title={user?.email}>
                <span className="avatar">{user?.name?.[0]?.toUpperCase()}</span>
                <span className="hide-mobile">{user?.name}</span>
                <button className="icon-btn" onClick={logout} title={t('Cerrar sesión')}><LogOut size={16} /></button>
              </div>
            )}
          </div>
        </header>
        <main className="content"><Outlet /></main>
      </div>
      <UploadPanel />
    </div>
  )
}

function SearchBox() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const loc = useLocation()
  const [params] = useSearchParams()
  const onSearch = loc.pathname === '/search'
  const [text, setText] = useState(onSearch ? params.get('q') ?? '' : '')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [f, setF] = useState({ kind: '', accountId: '', minMb: '', maxMb: '', from: '', to: '', tag: '' })
  const [accounts, setAccounts] = useState<Account[]>([])
  const [tags, setTags] = useState<{ tag: string; count: number }[]>([])
  const ref = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (!filtersOpen) return
    api.get<Account[]>('/accounts').then(setAccounts).catch(() => undefined)
    api.get<{ tag: string; count: number }[]>('/tags').then(setTags).catch(() => undefined)
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setFiltersOpen(false)
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [filtersOpen])
  useEffect(() => {
    if (onSearch) {
      setText(params.get('q') ?? '')
      setF({ kind: params.get('kind') ?? '', accountId: params.get('accountId') ?? '', minMb: params.get('minMb') ?? '', maxMb: params.get('maxMb') ?? '', from: params.get('from') ?? '', to: params.get('to') ?? '', tag: params.get('tag') ?? '' })
    }
  }, [onSearch, params])
  const submit = (e?: FormEvent) => {
    e?.preventDefault()
    const p = new URLSearchParams()
    if (text.trim()) p.set('q', text.trim())
    for (const [k, v] of Object.entries(f)) if (v) p.set(k, v)
    setFiltersOpen(false)
    navigate(p.toString() ? `/search?${p}` : '/')
  }
  const activeFilters = Object.values(f).filter(Boolean).length
  const kinds: [string, string][] = [['', t('Cualquiera')], ['image', t('Imágenes')], ['video', t('Vídeos')], ['audio', t('Audio')], ['document', t('Documentos')], ['archive', t('Comprimidos')], ['code', t('Código')], ['other', t('Otros')]]
  return (
    <form className="search" onSubmit={submit} ref={ref} role="search">
      <Search size={18} className="muted" />
      <input placeholder={t('Buscar archivos, carpetas y etiquetas…')} value={text} onChange={(e) => setText(e.target.value)} />
      <button type="button" className={`icon-btn ${activeFilters ? 'on' : ''}`} onClick={() => setFiltersOpen(!filtersOpen)} title={t('Filtros')}>
        <SlidersHorizontal size={18} />{activeFilters > 0 && <span className="dot">{activeFilters}</span>}
      </button>
      {filtersOpen && (
        <div className="filters">
          <div className="grid2">
            <label className="field"><span>{t('Tipo')}</span><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{kinds.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label className="field"><span>{t('Cuenta')}</span><select value={f.accountId} onChange={(e) => setF({ ...f, accountId: e.target.value })}><option value="">{t('Todas')}</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
            <label className="field"><span>{t('Tamaño mín. (MB)')}</span><input type="number" min={0} value={f.minMb} onChange={(e) => setF({ ...f, minMb: e.target.value })} /></label>
            <label className="field"><span>{t('Tamaño máx. (MB)')}</span><input type="number" min={0} value={f.maxMb} onChange={(e) => setF({ ...f, maxMb: e.target.value })} /></label>
            <label className="field"><span>{t('Desde')}</span><input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
            <label className="field"><span>{t('Hasta')}</span><input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
          </div>
          {tags.length > 0 && (
            <div className="field"><span>{t('Etiqueta')}</span>
              <div className="chips">{tags.slice(0, 20).map((tg) => <button type="button" key={tg.tag} className={`chip ${f.tag === tg.tag ? 'on' : ''}`} onClick={() => setF({ ...f, tag: f.tag === tg.tag ? '' : tg.tag })}>#{tg.tag} <small>{tg.count}</small></button>)}</div>
            </div>
          )}
          <div className="inline end">
            <button type="button" className="btn" onClick={() => setF({ kind: '', accountId: '', minMb: '', maxMb: '', from: '', to: '', tag: '' })}>{t('Limpiar')}</button>
            <button className="btn btn-primary">{t('Buscar')}</button>
          </div>
        </div>
      )}
    </form>
  )
}
