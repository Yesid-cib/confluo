import { all, one } from '../db.js'
import { forbidden, notFound } from '../lib/http.js'
import type { AuthUser } from '../lib/auth.js'

export type Role = 'owner' | 'editor' | 'viewer'
const rank: Record<Role, number> = { viewer: 1, editor: 2, owner: 3 }

export interface FileRow {
  id: string; user_id: string; account_id: string; folder_id: string | null; object_key: string; name: string; mime: string
  size: number; sha256: string | null; starred: number; description: string | null; created_at: string; updated_at: string
  opened_at: string | null; deleted_at: string | null; enc: string | null
}
export interface FolderRow {
  id: string; user_id: string; parent_id: string | null; name: string; color: string; icon: string | null; starred: number
  created_at: string; updated_at: string; deleted_at: string | null
}

function inviteRole(user: AuthUser, ownerId: string, targetType: 'file' | 'folder', targetId: string): Role | null {
  const row = one<{ role: Role }>(
    `SELECT role FROM invites WHERE owner_id = ? AND email = ? AND target_type = ? AND target_id = ? AND status = 'accepted'`,
    [ownerId, user.email, targetType, targetId],
  )
  return row?.role ?? null
}

function best(a: Role | null, b: Role | null): Role | null {
  if (!a) return b
  if (!b) return a
  return rank[a] >= rank[b] ? a : b
}

/** Ancestor chain, nearest first (cycle-safe). */
export function ancestors(folderId: string | null): FolderRow[] {
  const out: FolderRow[] = []
  const seen = new Set<string>()
  let cur = folderId
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    const f = one<FolderRow>('SELECT * FROM folders WHERE id = ?', [cur])
    if (!f) break
    out.push(f)
    cur = f.parent_id
  }
  return out
}

export function folderRole(user: AuthUser, folder: FolderRow): Role | null {
  if (folder.user_id === user.id) return 'owner'
  let role: Role | null = null
  for (const f of ancestors(folder.id)) role = best(role, inviteRole(user, folder.user_id, 'folder', f.id))
  return role
}

export function fileRole(user: AuthUser, file: FileRow): Role | null {
  if (file.user_id === user.id) return 'owner'
  let role = inviteRole(user, file.user_id, 'file', file.id)
  if (file.folder_id) {
    const folder = one<FolderRow>('SELECT * FROM folders WHERE id = ?', [file.folder_id])
    if (folder) role = best(role, folderRole(user, folder))
  }
  return role
}

export function loadFile(user: AuthUser, id: string, need: Role = 'viewer'): { file: FileRow; role: Role } {
  const file = one<FileRow>('SELECT * FROM files WHERE id = ?', [id])
  if (!file) throw notFound('File')
  const role = fileRole(user, file)
  if (!role) throw notFound('File')
  if (rank[role] < rank[need]) throw forbidden()
  if (file.deleted_at && role !== 'owner') throw notFound('File')
  return { file, role }
}

export function loadFolder(user: AuthUser, id: string, need: Role = 'viewer'): { folder: FolderRow; role: Role } {
  const folder = one<FolderRow>('SELECT * FROM folders WHERE id = ?', [id])
  if (!folder) throw notFound('Folder')
  const role = folderRole(user, folder)
  if (!role) throw notFound('Folder')
  if (rank[role] < rank[need]) throw forbidden()
  if (folder.deleted_at && role !== 'owner') throw notFound('Folder')
  return { folder, role }
}

/** All descendant folder ids of `rootId` (including itself). */
export function descendantFolderIds(rootId: string, liveOnly = false): string[] {
  return all<{ id: string }>(
    `WITH RECURSIVE tree(id) AS (SELECT ? UNION SELECT f.id FROM folders f JOIN tree t ON f.parent_id = t.id${liveOnly ? ' WHERE f.deleted_at IS NULL' : ''}) SELECT id FROM tree`,
    [rootId],
  ).map((r) => r.id)
}
