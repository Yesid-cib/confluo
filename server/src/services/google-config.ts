import { decrypt, encrypt } from '../lib/crypto.js'
import { getSetting, setSetting } from '../db.js'
import { config } from '../config.js'

interface Stored { clientId: string; clientSecret: string; redirectUri?: string }

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
  'openid',
]

export const defaultRedirectUri = () => `${config.publicUrl}/api/oauth/google/callback`

export function getGoogleConfig(): { clientId: string; clientSecret: string; redirectUri: string } | null {
  const fromEnv = process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
  if (fromEnv) {
    return { clientId: process.env.GOOGLE_CLIENT_ID!, clientSecret: process.env.GOOGLE_CLIENT_SECRET!, redirectUri: process.env.GOOGLE_REDIRECT_URI || defaultRedirectUri() }
  }
  const s = getSetting<Stored>('google_oauth')
  if (!s) return null
  return { clientId: decrypt(s.clientId), clientSecret: decrypt(s.clientSecret), redirectUri: s.redirectUri || defaultRedirectUri() }
}

export function setGoogleConfig(v: { clientId: string; clientSecret: string; redirectUri?: string } | null) {
  if (!v) return setSetting('google_oauth', null)
  setSetting('google_oauth', { clientId: encrypt(v.clientId), clientSecret: encrypt(v.clientSecret), redirectUri: v.redirectUri || undefined })
}

export const googleConfigSource = () => (process.env.GOOGLE_CLIENT_ID ? 'env' : getSetting('google_oauth') ? 'database' : null)
