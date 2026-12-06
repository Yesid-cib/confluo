export type Kind = 'image' | 'video' | 'audio' | 'document' | 'archive' | 'code' | 'other'
export type Role = 'owner' | 'editor' | 'viewer'

export interface User { id: string; name: string; email: string; role: 'admin' | 'user' }
export interface ServerInfo { registration: boolean; registrationMode?: 'open' | 'approval' | 'closed'; googleLogin: boolean; maxUploadBytes: number; version: string }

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
  id: string; provider: 'local' | 's3' | 'webdav' | 'gdrive'; label: string; status: string; lastError: string | null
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
