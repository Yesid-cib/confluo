import fs from 'node:fs'
import path from 'node:path'
import { config } from '../config.js'
import { decryptJson } from '../lib/crypto.js'
import { all, now, one, run } from '../db.js'
import { driverFor, type AccountRow } from '../drivers/index.js'

export interface AccountView {
  id: string
  provider: string
  label: string
  status: string
  lastError: string | null
  totalBytes: number | null
  usedBytes: number
  availableBytes: number | null
  appBytes: number
  fileCount: number
  readOnly: boolean
  quotaSyncedAt: string | null
  createdAt: string
}

export function indexedUsage(accountId: string) {
  return one<{ bytes: number; count: number }>(
    'SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS count FROM files WHERE account_id = ?', [accountId],
  )!
}

export async function syncQuota(account: AccountRow) {
  try {
    const q = await driverFor(account).quota()
    const appBytes = indexedUsage(account.id).bytes
    const used = q.used ?? appBytes
    const total = q.total ?? (q.free !== undefined ? used + q.free : null)
    run('UPDATE accounts SET total_bytes = ?, used_bytes = ?, quota_synced_at = ?, status = ?, last_error = NULL WHERE id = ?', [
      total, used, now(), 'connected', account.id,
    ])
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    run('UPDATE accounts SET last_error = ?, quota_synced_at = ?, status = ? WHERE id = ?', [msg.slice(0, 500), now(), 'error', account.id])
  }
}

/** Keep used_bytes roughly current between remote syncs (uploads and deletes we performed ourselves). */
export function adjustUsage(accountId: string, delta: number) {
  run('UPDATE accounts SET used_bytes = MAX(0, used_bytes + ?) WHERE id = ?', [delta, accountId])
}

export function getAccounts(userId: string) {
  return all<AccountRow>('SELECT * FROM accounts WHERE user_id = ? ORDER BY created_at', [userId])
}

export function getAccount(userId: string, id: string) {
  return one<AccountRow>('SELECT * FROM accounts WHERE id = ? AND user_id = ?', [id, userId])
}

export function toView(a: AccountRow): AccountView {
  const usage = indexedUsage(a.id)
  return {
    id: a.id,
    provider: a.provider,
    label: a.label,
    status: a.status,
    lastError: a.last_error,
    totalBytes: a.total_bytes,
    usedBytes: a.used_bytes,
    availableBytes: a.total_bytes === null ? null : Math.max(0, a.total_bytes - a.used_bytes),
    appBytes: usage.bytes,
    fileCount: usage.count,
    readOnly: !!a.read_only,
    quotaSyncedAt: a.quota_synced_at,
    createdAt: a.created_at,
  }
}

export async function refreshStale(userId: string, maxAgeMs: number) {
  const stale = getAccounts(userId).filter((a) => !a.quota_synced_at || Date.now() - Date.parse(a.quota_synced_at) > maxAgeMs)
  await Promise.allSettled(stale.map(syncQuota))
}

/**
 * Erases the data a local volume keeps on the server's own disk. Volumes Confluo created live in
 * DATA_DIR/volumes/<id> and are removed whole; for admin-chosen directories (LOCAL_ROOTS) only the
 * objects Confluo indexed are deleted. Remote providers keep their data: it belongs to that account.
 */
export async function wipeLocalVolume(acc: { id: string; provider: string; secret: string }) {
  if (acc.provider !== 'local') return
  const dir = path.resolve((decryptJson(acc.secret) as { path: string }).path)
  if (dir === path.join(config.volumesDir, acc.id)) return fs.promises.rm(dir, { recursive: true, force: true })
  const driver = driverFor(acc as AccountRow)
  for (const f of all<{ object_key: string }>('SELECT object_key FROM files WHERE account_id = ?', [acc.id])) {
    await driver.remove(f.object_key).catch(() => undefined)
  }
}
