import { useEffect, useRef, type ReactNode } from 'react'
import { Archive, Cloud, Code2, File, FileText, Film, HardDrive, Image, Music, Server, Users, X } from 'lucide-react'
import type { Account, Kind } from '../lib/types'
import { bytes, fullStamp, pct, stamp } from '../lib/format'
import { useI18n } from '../lib/i18n'

const KIND: Record<Kind, { icon: typeof File; color: string }> = {
  image: { icon: Image, color: '#e9658a' },
  video: { icon: Film, color: '#8b5cf6' },
  audio: { icon: Music, color: '#f59e0b' },
  document: { icon: FileText, color: '#3b82f6' },
  archive: { icon: Archive, color: '#a16207' },
  code: { icon: Code2, color: '#10b981' },
  other: { icon: File, color: '#64748b' },
}
export const kindColor = (k: Kind) => KIND[k]?.color ?? '#64748b'

export function FileIcon({ kind, size = 18 }: { kind: Kind; size?: number }) {
  const { icon: Icon, color } = KIND[kind] ?? KIND.other
  return <Icon size={size} color={color} aria-hidden />
}

export function FolderGlyph({ color, icon, size = 22 }: { color: string; icon?: string | null; size?: number }) {
  return (
    <span className="folder-glyph" style={{ width: size * 1.3, height: size }}>
      <svg viewBox="0 0 26 20" width={size * 1.3} height={size} aria-hidden>
        <path d="M2 4a2 2 0 0 1 2-2h6l2.5 2.5H22a2 2 0 0 1 2 2V16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z" fill={color} opacity=".9" />
        <path d="M2 7h22v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z" fill={color} />
      </svg>
      {icon && <span className="folder-emoji" style={{ fontSize: size * 0.5 }}>{icon}</span>}
    </span>
  )
}

export const PROVIDERS: Record<Account['provider'] | 'shared', { name: string; icon: typeof Cloud; color: string }> = {
  gdrive: { name: 'Google Drive', icon: Cloud, color: '#1a73e8' },
  gdrive_rc: { name: 'Google Drive', icon: Cloud, color: '#1a73e8' },
  s3: { name: 'S3', icon: Server, color: '#e47911' },
  webdav: { name: 'WebDAV', icon: Server, color: '#0d9488' },
  local: { name: 'Disco local', icon: HardDrive, color: '#6366f1' },
  shared: { name: 'Compartido contigo', icon: Users, color: '#64748b' },
}

export function ProviderIcon({ provider, size = 18 }: { provider: Account['provider'] | 'shared'; size?: number }) {
  const p = PROVIDERS[provider] ?? PROVIDERS.local
  return <span className="provider-icon" style={{ background: `${p.color}1a`, color: p.color }}><p.icon size={size} /></span>
}

export function Bar({ used, total, color }: { used: number; total: number | null; color?: string }) {
  const p = pct(used, total)
  const tone = p > 90 ? 'var(--danger)' : p > 75 ? 'var(--warn)' : color ?? 'var(--accent)'
  return <div className="bar" role="progressbar" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${total ? Math.max(p, 1) : 0}%`, background: tone }} /></div>
}

export function UsageText({ used, total }: { used: number; total: number | null }) {
  const { t } = useI18n()
  return <span className="muted small">{t('{used} de {total}', { used: bytes(used), total: total === null ? t('ilimitado') : bytes(total) })}</span>
}

export function Modal({ title, onClose, children, footer, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    ref.current?.querySelector<HTMLElement>('input, select, textarea, button.btn-primary')?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" ref={ref}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Cerrar"><X size={18} /></button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}

export function Empty({ icon, title, hint, action }: { icon: ReactNode; title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      {hint && <p className="muted">{hint}</p>}
      {action}
    </div>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small className="muted">{hint}</small>}
    </label>
  )
}

export function Spinner() {
  return <span className="spinner" aria-label="loading" />
}

export function copy(text: string) {
  return navigator.clipboard?.writeText(text).catch(() => {
    const ta = document.createElement('textarea')
    ta.value = text
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    ta.remove()
  })
}

/** Stable colour per storage account, so the same account always looks the same. */
export function accountColor(id: string) {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return `hsl(${h % 360} 65% 52%)`
}

/** Right-aligned tag: which account holds the file and when it was stored. */
export function StorageTag({ accountId, label, provider, at, compact }: { accountId: string | null; label: string; provider: string; at: string; compact?: boolean }) {
  const { t } = useI18n()
  const color = accountColor(accountId ?? `shared:${label}`)
  const p = PROVIDERS[provider as keyof typeof PROVIDERS] ?? PROVIDERS.local
  return (
    <span className={`stag ${compact ? 'compact' : ''}`} style={{ ['--acc' as string]: color }}
      title={t('Guardado en {acc} ({provider}) el {when}', { acc: label, provider: t(p.name), when: fullStamp(at) })}>
      <span className="stag-acc"><i className="stag-dot" /><p.icon size={12} /><span className="stag-label">{label}</span></span>
      <span className="stag-time">{stamp(at)}</span>
    </span>
  )
}
