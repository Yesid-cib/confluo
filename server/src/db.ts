import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { config } from './config.js'

export const db = new DatabaseSync(process.env.CONFLUO_DB === ':memory:' ? ':memory:' : config.dbFile)
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')

type Value = SQLInputValue | boolean | undefined | string[]
type Params = Record<string, Value> | Value[]

function norm(p?: Params): any {
  if (!p) return []
  const fix = (v: Value): SQLInputValue => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : Array.isArray(v) ? String(v[0]) : v)
  if (Array.isArray(p)) return p.map(fix)
  const o: Record<string, SQLInputValue> = {}
  for (const [k, v] of Object.entries(p)) o[k] = fix(v)
  return o
}
const call = (p?: Params) => (Array.isArray(norm(p)) ? norm(p) : [norm(p)])

export function one<T = any>(sql: string, p?: Params): T | undefined {
  return db.prepare(sql).get(...call(p)) as T | undefined
}
export function all<T = any>(sql: string, p?: Params): T[] {
  return db.prepare(sql).all(...call(p)) as T[]
}
export function run(sql: string, p?: Params) {
  return db.prepare(sql).run(...call(p))
}
export function tx<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const r = fn()
    db.exec('COMMIT')
    return r
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
export const now = () => new Date().toISOString()

const migrations: string[] = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT,
    role TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    user_agent TEXT,
    ip TEXT,
    expires_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE oauth_states (
    state_hash TEXT PRIMARY KEY,
    user_id TEXT,
    flow TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    label TEXT NOT NULL,
    external_id TEXT,
    secret TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'connected',
    last_error TEXT,
    total_bytes INTEGER,
    used_bytes INTEGER NOT NULL DEFAULT 0,
    quota_synced_at TEXT,
    read_only INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX accounts_user ON accounts(user_id);
  CREATE TABLE folders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#4f7cff',
    icon TEXT,
    starred INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE INDEX folders_parent ON folders(user_id, parent_id, deleted_at);
  CREATE TABLE files (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
    object_key TEXT NOT NULL,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT,
    starred INTEGER NOT NULL DEFAULT 0,
    description TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    opened_at TEXT,
    deleted_at TEXT
  );
  CREATE INDEX files_folder ON files(user_id, folder_id, deleted_at);
  CREATE INDEX files_hash ON files(user_id, sha256);
  CREATE INDEX files_account ON files(account_id);
  CREATE TABLE file_tags (
    file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    tag TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (file_id, tag)
  );
  CREATE TABLE shares (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    password_hash TEXT,
    expires_at TEXT,
    max_downloads INTEGER,
    download_count INTEGER NOT NULL DEFAULT 0,
    view_count INTEGER NOT NULL DEFAULT 0,
    allow_download INTEGER NOT NULL DEFAULT 1,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX shares_target ON shares(target_type, target_id);
  CREATE TABLE invites (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL COLLATE NOCASE,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'viewer',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    responded_at TEXT,
    UNIQUE (owner_id, email, target_type, target_id)
  );
  CREATE INDEX invites_email ON invites(email, status);
  CREATE TABLE api_keys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    scopes TEXT NOT NULL,
    last_used_at TEXT,
    expires_at TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE routing (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    mode TEXT NOT NULL DEFAULT 'most_available',
    priority TEXT NOT NULL DEFAULT '[]',
    rules TEXT NOT NULL DEFAULT '[]',
    reserve_percent INTEGER NOT NULL DEFAULT 0,
    cursor INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    action TEXT NOT NULL,
    entity_type TEXT,
    entity_id TEXT,
    meta TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX activity_user ON activity(user_id, id);
  `,
  `
  -- Security round 3: content encryption, account approval, two-factor authentication.
  ALTER TABLE files ADD COLUMN enc TEXT;
  ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
  ALTER TABLE users ADD COLUMN totp_secret TEXT;
  ALTER TABLE users ADD COLUMN totp_pending TEXT;
  ALTER TABLE users ADD COLUMN totp_last_step INTEGER;
  ALTER TABLE users ADD COLUMN recovery_codes TEXT;
  `,
  `
  -- Security round 5: when the person last proved who they are in this session (sign-in or re-confirmation).
  ALTER TABLE sessions ADD COLUMN auth_at TEXT;
  `,
]

export function migrate() {
  const version = (one<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0) as number
  for (let i = version; i < migrations.length; i++) {
    tx(() => {
      db.exec(migrations[i])
      db.exec(`PRAGMA user_version = ${i + 1}`)
    })
    console.log(`[db] applied migration ${i + 1}`)
  }
}

export function getSetting<T>(key: string): T | null {
  const row = one<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key])
  return row ? (JSON.parse(row.value) as T) : null
}
export function setSetting(key: string, value: unknown) {
  if (value === null) run('DELETE FROM settings WHERE key = ?', [key])
  else run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, JSON.stringify(value)])
}

export function logActivity(userId: string | null, action: string, entityType?: string, entityId?: string | null, meta?: Record<string, unknown>) {
  run('INSERT INTO activity (user_id, action, entity_type, entity_id, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
    userId, action, entityType ?? null, entityId ?? null, meta ? JSON.stringify(meta) : null, now(),
  ])
}
