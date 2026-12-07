import { useState } from 'react'
import { Activity, ArrowRightLeft, Download, FolderPlus, KeyRound, LogIn, Pencil, Share2, Trash2, Upload, UserPlus } from 'lucide-react'
import { api, qs } from '../lib/api'
import { useAsync } from '../lib/app'
import { ago, bytes, date } from '../lib/format'
import { useI18n } from '../lib/i18n'
import { Empty } from '../components/ui'

interface Entry { id: number; action: string; entityType: string | null; entityId: string | null; meta: Record<string, any> | null; createdAt: string }

const ICONS: Record<string, typeof Activity> = { file: Upload, folder: FolderPlus, share: Share2, invite: UserPlus, auth: LogIn, apikey: KeyRound, batch: Trash2, account: ArrowRightLeft, zip: Download, api: Upload }

export function ActivityPage() {
  const { t } = useI18n()
  const [filter, setFilter] = useState('')
  const [extra, setExtra] = useState<Entry[]>([])
  const { data } = useAsync(() => { setExtra([]); return api.get<Entry[]>(`/activity${qs({ action: filter, limit: 50 })}`) }, [filter])
  const rows = [...(data ?? []), ...extra]
  const more = async () => {
    const last = rows[rows.length - 1]
    if (last) setExtra([...extra, ...(await api.get<Entry[]>(`/activity${qs({ action: filter, limit: 50, before: last.id })}`))])
  }
  const describe = (e: Entry) => {
    const m = e.meta ?? {}
    const map: Record<string, string> = {
      'file.upload': t('Subiste «{name}» ({size}) a {acc}', { name: m.name, size: bytes(m.size ?? 0), acc: m.account }),
      'file.download': t('Descargaste «{name}»', { name: m.name }),
      'file.rename': t('Renombraste «{from}» a «{to}»', { from: m.from, to: m.to }),
      'file.move': t('Moviste «{name}»', { name: m.name }),
      'file.transfer': t('Trasladaste «{name}» a {to}', { name: m.name, to: m.to }),
      'folder.create': t('Creaste la carpeta «{name}»', { name: m.name }),
      'folder.rename': t('Renombraste la carpeta «{from}» a «{to}»', { from: m.from, to: m.to }),
      'share.create': t('Creaste un enlace público para «{name}»', { name: m.name }),
      'share.revoke': t('Revocaste un enlace público'),
      'share.download': t('Alguien descargó «{name}» con un enlace público', { name: m.name }),
      'invite.create': t('Invitaste a {email} como {role}', { email: m.email, role: m.role === 'editor' ? t('Editor') : t('Lector') }),
      'invite.accept': t('Aceptaste una invitación'),
      'invite.decline': t('Rechazaste una invitación'),
      'batch.trash': t('Moviste {n} elemento(s) a la papelera', { n: (m.files ?? 0) + (m.folders ?? 0) }),
      'batch.restore': t('Restauraste {n} elemento(s)', { n: (m.files ?? 0) + (m.folders ?? 0) }),
      'batch.delete': t('Eliminaste para siempre {n} elemento(s)', { n: (m.files ?? 0) + (m.folders ?? 0) }),
      'batch.move': t('Moviste {n} elemento(s)', { n: (m.files ?? 0) + (m.folders ?? 0) }),
      'trash.empty': t('Vaciaste la papelera'),
      'account.connect': t('Conectaste {label}', { label: m.label }),
      'account.disconnect': t('Desconectaste {label}', { label: m.label }),
      'account.import': t('Importaste {n} archivos externos', { n: m.imported }),
      'account.evacuate': t('Moviste {n} archivos fuera de una cuenta', { n: m.moved }),
      'drive.import': t('Pasaste {n} archivos desde Google Drive', { n: m.imported }),
      'auth.login': t('Iniciaste sesión'),
      'auth.register': t('Creaste tu cuenta'),
      'auth.password_changed': t('Cambiaste tu contraseña'),
      'apikey.create': t('Creaste la clave API «{name}»', { name: m.name }),
      'apikey.revoke': t('Revocaste una clave API'),
      'api.upload': t('Se subieron {n} archivo(s) por la API', { n: m.files }),
      'zip.download': t('Descargaste un ZIP con {n} archivos', { n: m.files }),
      'routing.update': t('Cambiaste la política de subida'),
    }
    return map[e.action] ?? e.action
  }
  const filters: [string, string][] = [['', t('Todo')], ['file', t('Archivos')], ['folder', t('Carpetas')], ['share', t('Enlaces')], ['invite', t('Invitaciones')], ['account', t('Cuentas')], ['auth', t('Sesión')]]
  return (
    <div className="page">
      <div className="page-head"><h1>{t('Actividad')}</h1></div>
      <div className="chips">{filters.map(([v, l]) => <button key={v} className={`chip ${filter === v ? 'on' : ''}`} onClick={() => setFilter(v)}>{l}</button>)}</div>
      {!rows.length ? <Empty icon={<Activity size={40} />} title={t('Sin actividad')} /> : (
        <ul className="timeline">
          {rows.map((e) => {
            const Icon = ICONS[e.action.split('.')[0]] ?? (e.action.includes('rename') ? Pencil : Activity)
            return <li key={e.id}><span className="tl-icon"><Icon size={14} /></span><span className="grow">{describe(e)}</span><time className="muted small" title={date(e.createdAt, true)}>{ago(e.createdAt)}</time></li>
          })}
        </ul>
      )}
      {(data?.length ?? 0) >= 50 && <div className="center"><button className="btn" onClick={more}>{t('Cargar más')}</button></div>}
    </div>
  )
}
