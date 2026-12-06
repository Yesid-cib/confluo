import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Check, Copy, ExternalLink, Inbox, Link2, Lock, Trash2, X } from 'lucide-react'
import { api } from '../lib/api'
import { bus, useAsync, useToast } from '../lib/app'
import { date } from '../lib/format'
import { useI18n } from '../lib/i18n'
import type { FileItem, FolderItem, Invite, Share } from '../lib/types'
import { FileBrowser } from '../components/FileBrowser'
import { Empty, copy } from '../components/ui'

export function SharedPage() {
  const { t } = useI18n()
  const toast = useToast()
  const navigate = useNavigate()
  const [tab, setTab] = useState<'with-me' | 'links' | 'invites'>('with-me')
  const items = useAsync(() => api.get<{ folders: FolderItem[]; files: FileItem[] }>('/invites/items'), [])
  const invites = useAsync(() => api.get<{ sent: Invite[]; received: Invite[] }>('/invites'), [])
  const shares = useAsync(() => api.get<Share[]>('/shares'), [])
  const pending = invites.data?.received.filter((i) => i.status === 'pending') ?? []

  const answer = async (id: string, a: 'accept' | 'decline') => {
    await api.post(`/invites/${id}/${a}`)
    toast(a === 'accept' ? t('Invitación aceptada') : t('Invitación rechazada'))
    bus.emit()
  }

  return (
    <div className="page">
      <div className="page-head"><h1>{t('Compartido')}</h1></div>
      {pending.length > 0 && (
        <div className="card stack invites-pending">
          <b><Inbox size={16} /> {t('Invitaciones pendientes')}</b>
          {pending.map((i) => (
            <div className="list-row" key={i.id}>
              <span className="avatar sm">{i.owner?.name[0]}</span>
              <span className="grow"><b>{i.owner?.name}</b> {t('te invitó a')} <b>{i.targetName}</b> <span className="muted">({i.role === 'editor' ? t('Editor') : t('Lector')})</span></span>
              <button className="btn btn-primary" onClick={() => answer(i.id, 'accept')}><Check size={16} /> {t('Aceptar')}</button>
              <button className="btn" onClick={() => answer(i.id, 'decline')}><X size={16} /></button>
            </div>
          ))}
        </div>
      )}
      <div className="tabs">
        <button className={tab === 'with-me' ? 'on' : ''} onClick={() => setTab('with-me')}>{t('Compartido conmigo')}</button>
        <button className={tab === 'links' ? 'on' : ''} onClick={() => setTab('links')}>{t('Mis enlaces')} <span className="count">{shares.data?.length ?? 0}</span></button>
        <button className={tab === 'invites' ? 'on' : ''} onClick={() => setTab('invites')}>{t('Personas invitadas')} <span className="count">{invites.data?.sent.length ?? 0}</span></button>
      </div>
      {tab === 'with-me' && (
        <FileBrowser mode="shared" folders={items.data?.folders ?? []} files={items.data?.files ?? []} role="viewer" folderId={null}
          onOpenFolder={(id) => navigate(`/folder/${id}`)} loading={items.loading}
          empty={<Empty icon={<Inbox size={40} />} title={t('Nadie ha compartido nada contigo aún')} hint={t('Cuando otra persona te invite a un archivo o carpeta, aparecerá aquí.')} />} />
      )}
      {tab === 'links' && (
        shares.data?.length ? (
          <table className="ftable plain">
            <thead><tr><th>{t('Elemento')}</th><th className="hide-mobile">{t('Protección')}</th><th className="num">{t('Visitas')}</th><th className="num">{t('Descargas')}</th><th className="hide-mobile">{t('Creado')}</th><th /></tr></thead>
            <tbody>
              {shares.data.map((s) => (
                <tr key={s.id} className={s.expired ? 'faded' : ''}>
                  <td><Link2 size={14} /> {s.targetName} {s.expired && <span className="chip warn">{t('Caducado')}</span>}</td>
                  <td className="hide-mobile small">{s.hasPassword && <span className="chip"><Lock size={12} /> {t('Contraseña')}</span>} {s.expiresAt && <span className="chip">{t('Expira')} {date(s.expiresAt)}</span>} {!s.allowDownload && <span className="chip">{t('Solo ver')}</span>}</td>
                  <td className="num">{s.viewCount}</td>
                  <td className="num">{s.downloadCount}{s.maxDownloads !== null && `/${s.maxDownloads}`}</td>
                  <td className="hide-mobile muted">{date(s.createdAt)}</td>
                  <td className="actions">
                    <button className="icon-btn" title={t('Copiar')} onClick={() => copy(location.origin + s.url).then(() => toast(t('Copiado')))}><Copy size={16} /></button>
                    <a className="icon-btn" href={s.url} target="_blank" rel="noreferrer" title={t('Abrir')}><ExternalLink size={16} /></a>
                    <button className="icon-btn danger" title={t('Revocar')} onClick={async () => { await api.del(`/shares/${s.id}`); bus.emit() }}><Trash2 size={16} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <Empty icon={<Link2 size={40} />} title={t('No tienes enlaces públicos')} hint={t('Haz clic derecho en un archivo o carpeta → Compartir.')} />
      )}
      {tab === 'invites' && (
        invites.data?.sent.length ? (
          <table className="ftable plain">
            <thead><tr><th>{t('Persona')}</th><th>{t('Elemento')}</th><th>{t('Rol')}</th><th>{t('Estado')}</th><th /></tr></thead>
            <tbody>
              {invites.data.sent.map((i) => (
                <tr key={i.id}>
                  <td>{i.email}</td><td>{i.targetName}</td><td>{i.role === 'editor' ? t('Editor') : t('Lector')}</td>
                  <td><span className={`chip ${i.status === 'accepted' ? 'ok' : i.status === 'declined' ? 'warn' : ''}`}>{i.status === 'accepted' ? t('Aceptada') : i.status === 'pending' ? t('Pendiente') : t('Rechazada')}</span></td>
                  <td className="actions"><button className="icon-btn danger" onClick={async () => { await api.del(`/invites/${i.id}`); bus.emit() }} title={t('Quitar acceso')}><Trash2 size={16} /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <Empty icon={<Inbox size={40} />} title={t('No has invitado a nadie')} hint={t('Comparte una carpeta con otra persona como lectora o editora.')} />
      )}
    </div>
  )
}
