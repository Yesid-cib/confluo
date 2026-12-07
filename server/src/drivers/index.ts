import { decryptJson, encryptJson } from '../lib/crypto.js'
import { one, run } from '../db.js'
import { GDriveDriver, type GDriveSecret } from './gdrive.js'
import { LocalDriver, type LocalSecret } from './local.js'
import { RDriveDriver, type RDriveSecret } from './rdrive.js'
import { S3Driver, type S3Secret } from './s3.js'
import type { ProviderId, StorageDriver } from './types.js'
import { WebDavDriver, type WebDavSecret } from './webdav.js'

export interface AccountRow {
  id: string
  user_id: string
  provider: ProviderId
  label: string
  external_id: string | null
  secret: string
  status: string
  last_error: string | null
  total_bytes: number | null
  used_bytes: number
  quota_synced_at: string | null
  read_only: number
  created_at: string
}

export function driverFor(account: Pick<AccountRow, 'id' | 'provider' | 'secret'> & { user_id?: string }): StorageDriver {
  const secret = decryptJson<any>(account.secret)
  // Network accounts of non-administrators may only ever reach public addresses (SSRF / DNS rebinding).
  if ((account.provider === 's3' || account.provider === 'webdav') && secret.guard === undefined) {
    const owner = account.user_id ? one<{ role: string }>('SELECT role FROM users WHERE id = ?', [account.user_id]) : undefined
    secret.guard = owner?.role !== 'admin'
  }
  switch (account.provider) {
    case 'local': return new LocalDriver(secret as LocalSecret)
    case 's3': return new S3Driver(secret as S3Secret)
    case 'webdav': return new WebDavDriver(secret as WebDavSecret)
    case 'gdrive': return new GDriveDriver(secret as GDriveSecret, (next) => {
      run('UPDATE accounts SET secret = ? WHERE id = ?', [encryptJson(next), account.id])
    })
    case 'gdrive_rc': return new RDriveDriver(secret as RDriveSecret)
    default: throw new Error(`Unknown provider ${account.provider}`)
  }
}

export function driverFromSecret(provider: ProviderId, secret: unknown): StorageDriver {
  switch (provider) {
    case 'local': return new LocalDriver(secret as LocalSecret)
    case 's3': return new S3Driver(secret as S3Secret)
    case 'webdav': return new WebDavDriver(secret as WebDavSecret)
    case 'gdrive_rc': return new RDriveDriver(secret as RDriveSecret)
    default: throw new Error(`Cannot test provider ${provider} directly`)
  }
}
