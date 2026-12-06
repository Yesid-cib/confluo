import { HttpError } from './http.js'

// Most common passwords from public breach lists (the ones attackers try first).
const COMMON = new Set(`123456 123456789 12345678 password qwerty123 qwerty 1q2w3e4r 12345 1234567890 111111 123123 abc123
password1 1234567 000000 iloveyou 1234 qwertyuiop 123321 654321 666666 987654321 123qwe 1qaz2wsx 7777777 superman
asdfghjkl dragon monkey football baseball letmein welcome login admin admin123 princess sunshine master shadow
passw0rd password123 qwerty1234 contraseña contrasena contraseña123 contrasena123 hola1234 holamundo teamo123
micontraseña 1234567891 0123456789 zaq12wsx trustno1 starwars whatever freedom computer michael jennifer
charlie hello123 abcd1234 changeme secret123 confluo confluo123 googledrive 1q2w3e4r5t q1w2e3r4t5 aa123456
11111111 88888888 12341234 iloveyou1 qwerty12345 asdf1234 welcome1 password12 abcdef123 mustang access`.split(/\s+/))

/** Rejects weak passwords: too short, very common, or built from the user's own name or email. */
export function assertStrongPassword(password: string, ctx: { email?: string; name?: string } = {}) {
  const fail = (m: string) => { throw new HttpError(400, 'WEAK_PASSWORD', m) }
  if (password.length < 10) fail('Use at least 10 characters')
  if (password.length > 200) fail('Password is too long')
  const lower = password.toLowerCase()
  if (COMMON.has(lower) || COMMON.has(lower.replace(/\d+$/, ''))) fail('This password is too common')
  if (new Set(lower).size < 4) fail('Use a more varied password')
  const personal = [ctx.email?.split('@')[0], ...(ctx.name ?? '').split(/\s+/)].filter((x): x is string => !!x && x.length >= 4)
  if (personal.some((p) => lower.includes(p.toLowerCase()))) fail('Do not use your name or email in the password')
}
