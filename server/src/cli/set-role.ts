import { migrate, run } from '../db.js'

const [email, role] = process.argv.slice(2)
if (!email || !['admin', 'user'].includes(role)) {
  console.error('Usage: npm run user:role -- <email> <admin|user>')
  process.exit(1)
}
migrate()
const r = run('UPDATE users SET role = ? WHERE email = ?', [role, email.toLowerCase()])
console.log(r.changes ? `${email} is now ${role}` : `No user with email ${email}`)
process.exit(r.changes ? 0 : 1)
