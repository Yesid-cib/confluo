import { getLang, translate } from './i18n'

export function bytes(n: number | null | undefined, digits = 1) {
  if (n === null || n === undefined) return '∞'
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB', 'PB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v.toFixed(v >= 100 ? 0 : digits)} ${units[i]}`
}

export function date(iso: string | null | undefined, withTime = false) {
  if (!iso) return '—'
  const d = new Date(iso)
  return d.toLocaleDateString(getLang() === 'es' ? 'es' : 'en', { day: 'numeric', month: 'short', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) })
}

export function ago(iso: string | null | undefined) {
  if (!iso) return '—'
  const s = (Date.now() - Date.parse(iso)) / 1000
  const rtf = new Intl.RelativeTimeFormat(getLang(), { numeric: 'auto' })
  if (s < 60) return rtf.format(-Math.round(s), 'second')
  if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute')
  if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour')
  if (s < 86400 * 30) return rtf.format(-Math.round(s / 86400), 'day')
  return date(iso)
}

export const pct = (used: number, total: number | null) => (total ? Math.min(100, (used / total) * 100) : 0)

/** Upload stamp for the storage tag: "Hoy 14:43", "Ayer 09:10" or "6 dic 2026 · 14:43". */
export function stamp(iso: string) {
  const d = new Date(iso)
  const locale = getLang() === 'es' ? 'es' : 'en'
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(new Date()) - day(d)) / 86400_000)
  if (diff === 0) return `${translate('Hoy')} ${time}`
  if (diff === 1) return `${translate('Ayer')} ${time}`
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return `${d.toLocaleDateString(locale, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })} · ${time}`
}

export const fullStamp = (iso: string) => new Date(iso).toLocaleString(getLang() === 'es' ? 'es' : 'en', { dateStyle: 'long', timeStyle: 'medium' })

/** Alphabetical bucket of a name: A–Z, Ñ (kept apart, as in Spanish) or # for digits and symbols. */
export function letterOf(name: string) {
  const first = name.trim().charAt(0).toUpperCase()
  if (first === 'Ñ') return 'Ñ'
  const base = first.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  return /^[A-Z]$/.test(base) ? base : '#'
}
export const ALPHABET = ['#', ...'ABCDEFGHIJKLMN'.split(''), 'Ñ', ...'OPQRSTUVWXYZ'.split('')]
const collator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' })
export const compareNames = (a: string, b: string) => {
  const la = ALPHABET.indexOf(letterOf(a))
  const lb = ALPHABET.indexOf(letterOf(b))
  return la - lb || collator.compare(a, b)
}
