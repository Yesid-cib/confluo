export type Kind = 'image' | 'video' | 'audio' | 'document' | 'archive' | 'code' | 'other'
export type Role = 'owner' | 'editor' | 'viewer'

export interface User {
  id: string; name: string; email: string; role: 'admin' | 'user'
  /** Ways this person can confirm who they are before a sensitive action. */
  hasPassword?: boolean; twoFactor?: boolean; linkedGoogle?: boolean
}
export interface ServerInfo {
  registration: boolean; registrationMode?: 'open' | 'approval' | 'closed'; googleLogin: boolean; maxUploadBytes: number
  /** Local mode (desktop app): no sign-in, this computer's user is the owner; Google only connects storage. */
  local?: boolean
  /** Only sent to signed-in people. */
  version?: string
  /** No account exists yet: the first one becomes the administrator. */
  setup?: boolean
  /** Creating that first account from this browser needs the setup code from the server log. */
  setupCodeRequired?: boolean
  /** Google without a Google Cloud project (rclone is installed on the server). */
  googleLocal?: boolean
  /** This browser runs on the same device as the server (needed for googleLocal). */
  onDevice?: boolean
  maxGoogleAccounts?: number
}

export interface FileItem {
  id: string; name: string; mime: string; kind: Kind; size: number; sha256: string | null; folderId: string | null
  encrypted?: boolean; accountId: string | null; accountLabel: string; provider: string; starred: boolean; description: string | null; tags: string[]
  shared: boolean; ownerId: string; createdAt: string; updatedAt: string; openedAt: string | null; deletedAt: string | null
  path?: string; sharedRole?: Role; ownerName?: string
}
export interface FolderItem {
  id: string; name: string; parentId: string | null; color: string; icon: string | null; starred: boolean; ownerId: string
  createdAt: string; updatedAt: string; deletedAt: string | null; itemCount: number; sharedRole?: Role; ownerName?: string
}
export interface Crumb { id: string; name: string }
export interface Account {
  id: string; provider: 'local' | 's3' | 'webdav' | 'gdrive' | 'gdrive_rc'; label: string; status: string; lastError: string | null
  totalBytes: number | null; usedBytes: number; availableBytes: number | null; appBytes: number; fileCount: number
  readOnly: boolean; quotaSyncedAt: string | null; createdAt: string
}
export interface Summary {
  totalBytes: number | null; usedBytes: number; availableBytes: number | null; accountCount: number
  byKind: Record<string, { bytes: number; count: number }>; trash: { bytes: number; count: number }
}
export interface Share {
  id: string; token: string; url: string; targetType: 'file' | 'folder'; targetId: string; targetName: string; hasPassword: boolean
  expiresAt: string | null; maxDownloads: number | null; downloadCount: number; viewCount: number; allowDownload: boolean
  createdAt: string; expired: boolean
}
export interface Invite {
  id: string; email: string; targetType: 'file' | 'folder'; targetId: string; targetName: string; role: 'viewer' | 'editor'
  status: 'pending' | 'accepted' | 'declined'; createdAt: string; owner?: { name: string; email: string }
}

export const isGoogle = (a: Pick<Account, 'provider'>) => a.provider === 'gdrive' || a.provider === 'gdrive_rc'

/** An entry of the user's own Google Drive, as "Pasar desde Google Drive" shows it. */
export interface DriveItem {
  id: string; name: string; mimeType: string; folder: boolean; size: number | null; modifiedTime: string | null
  exportAs: { mime: string; ext: string } | null; importable: boolean
}
export interface ImportJob {
  id: string; accountId: string; accountLabel: string; status: 'scanning' | 'running' | 'done' | 'cancelled' | 'failed'
  folderId: string | null; deleteOriginal: boolean; total: number; done: number; imported: number; skipped: number; bytes: number
  current: string | null; errors: { name: string; message: string }[]; keptOriginals: number; startedAt: string; finishedAt: string | null; error: string | null
}
