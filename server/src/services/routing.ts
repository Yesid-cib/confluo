import { all, one, run } from '../db.js'
import { config } from '../config.js'
import { getAccounts, refreshStale } from './accounts.js'
import type { AccountRow } from '../drivers/index.js'

export const ROUTING_MODES = ['most_available', 'balanced', 'round_robin', 'priority', 'fill_first'] as const
export type RoutingMode = (typeof ROUTING_MODES)[number]
export const FILE_KINDS = ['image', 'video', 'audio', 'document', 'archive', 'code', 'other'] as const
export type FileKind = (typeof FILE_KINDS)[number]

export interface RoutingRule { kind: FileKind; accountId: string }
export interface RoutingPolicy { mode: RoutingMode; priority: string[]; rules: RoutingRule[]; reservePercent: number; cursor: number }

export function kindOf(mime: string, name = ''): FileKind {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  if (/zip|rar|7z|tar|gzip|x-bzip|x-xz/.test(mime) || ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'xz', 'bz2'].includes(ext)) return 'archive'
  if (/pdf|msword|officedocument|opendocument|rtf|epub|csv/.test(mime) || ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'txt', 'md', 'csv', 'epub'].includes(ext)) return 'document'
  if (/json|javascript|typescript|xml|x-sh|x-python|html|css/.test(mime) || ['js', 'ts', 'tsx', 'jsx', 'py', 'go', 'rs', 'java', 'c', 'cpp', 'h', 'rb', 'php', 'sh', 'json', 'yml', 'yaml', 'toml', 'sql', 'html', 'css'].includes(ext)) return 'code'
  if (mime.startsWith('text/')) return 'document'
  return 'other'
}

export function getPolicy(userId: string): RoutingPolicy {
  let row = one<any>('SELECT * FROM routing WHERE user_id = ?', [userId])
  if (!row) {
    run('INSERT INTO routing (user_id) VALUES (?)', [userId])
    row = one<any>('SELECT * FROM routing WHERE user_id = ?', [userId])
  }
  return {
    mode: (ROUTING_MODES as readonly string[]).includes(row.mode) ? row.mode : 'most_available',
    priority: JSON.parse(row.priority),
    rules: JSON.parse(row.rules),
    reservePercent: row.reserve_percent,
    cursor: row.cursor,
  }
}

export function savePolicy(userId: string, p: Omit<RoutingPolicy, 'cursor'>) {
  getPolicy(userId)
  run('UPDATE routing SET mode = ?, priority = ?, rules = ?, reserve_percent = ? WHERE user_id = ?', [
    p.mode, JSON.stringify(p.priority), JSON.stringify(p.rules), p.reservePercent, userId,
  ])
}

interface Candidate { account: AccountRow; available: number; ratio: number }

function orderByPriority(list: Candidate[], priority: string[]) {
  const pos = new Map(priority.map((id, i) => [id, i]))
  return [...list].sort((a, b) => (pos.get(a.account.id) ?? 1e9) - (pos.get(b.account.id) ?? 1e9) || a.account.created_at.localeCompare(b.account.created_at))
}

/**
 * Picks the account that should receive a new file.
 * `reserved` holds bytes already promised to in-flight uploads so parallel uploads do not overfill an account.
 */
export async function selectAccount(userId: string, size: number, mime: string, name: string, reserved: Map<string, number> = inFlight(userId)) {
  await refreshStale(userId, config.quotaStaleMs)
  const policy = getPolicy(userId)
  const candidates: Candidate[] = getAccounts(userId)
    .filter((a) => a.status === 'connected' && !a.read_only)
    .map((account) => {
      const reserve = account.total_bytes ? (account.total_bytes * policy.reservePercent) / 100 : 0
      const available = account.total_bytes === null ? Number.POSITIVE_INFINITY : account.total_bytes - account.used_bytes - reserve - (reserved.get(account.id) ?? 0)
      const ratio = account.total_bytes ? (account.used_bytes + (reserved.get(account.id) ?? 0)) / account.total_bytes : 0
      return { account, available, ratio }
    })
    .filter((c) => c.available >= size)
  if (!candidates.length) return null

  // Type rules win when the target still has room.
  const kind = kindOf(mime, name)
  for (const rule of policy.rules.filter((r) => r.kind === kind)) {
    const hit = candidates.find((c) => c.account.id === rule.accountId)
    if (hit) return hit.account
  }

  switch (policy.mode) {
    case 'priority':
    case 'fill_first':
      return orderByPriority(candidates, policy.priority)[0].account
    case 'round_robin': {
      const ordered = orderByPriority(candidates, policy.priority)
      run('UPDATE routing SET cursor = cursor + 1 WHERE user_id = ?', [userId])
      return ordered[policy.cursor % ordered.length].account
    }
    case 'balanced':
      return [...candidates].sort((a, b) => a.ratio - b.ratio)[0].account
    default:
      return [...candidates].sort((a, b) => b.available - a.available)[0].account
  }
}

/** Bytes currently being uploaded per account (in-process bookkeeping). */
const inflight = new Map<string, Map<string, number>>()
export function inFlight(userId: string) {
  let m = inflight.get(userId)
  if (!m) inflight.set(userId, (m = new Map()))
  return m
}
export function reserve(userId: string, accountId: string, bytes: number) {
  const m = inFlight(userId)
  m.set(accountId, (m.get(accountId) ?? 0) + bytes)
  return () => {
    const left = (m.get(accountId) ?? 0) - bytes
    if (left <= 0) m.delete(accountId)
    else m.set(accountId, left)
  }
}

export function storageSummary(userId: string) {
  const accounts = getAccounts(userId)
  const total = accounts.some((a) => a.total_bytes === null) ? null : accounts.reduce((s, a) => s + (a.total_bytes ?? 0), 0)
  const used = accounts.reduce((s, a) => s + a.used_bytes, 0)
  const byKind = all<{ mime: string; name: string; size: number }>('SELECT mime, name, size FROM files WHERE user_id = ? AND deleted_at IS NULL', [userId])
    .reduce<Record<string, { bytes: number; count: number }>>((acc, f) => {
      const k = kindOf(f.mime, f.name)
      acc[k] ??= { bytes: 0, count: 0 }
      acc[k].bytes += f.size
      acc[k].count += 1
      return acc
    }, {})
  const trash = one<{ bytes: number; count: number }>('SELECT COALESCE(SUM(size),0) bytes, COUNT(*) count FROM files WHERE user_id = ? AND deleted_at IS NOT NULL', [userId])!
  return { totalBytes: total, usedBytes: used, availableBytes: total === null ? null : Math.max(0, total - used), accountCount: accounts.length, byKind, trash }
}
