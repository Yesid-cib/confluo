import { useMemo } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ChevronRight, Clock, Cloud, Database, FolderOpen, Search, Star, Trash2 } from 'lucide-react'
import { api, qs } from '../lib/api'
import { bus, useAsync, useToast } from '../lib/app'
import { useI18n } from '../lib/i18n'
import type { Account, Crumb, FileItem, FolderItem, Role } from '../lib/types'
import { FileBrowser, type Mode } from '../components/FileBrowser'
import { Empty } from '../components/ui'
import { useState } from 'react'
import { ConfirmDialog } from '../components/dialogs'

interface Listing { folders: FolderItem[]; files: FileItem[]; folder?: FolderItem | null; role?: Role; breadcrumbs?: Crumb[] }

export function FilesPage({ mode }: { mode: Exclude<Mode, 'shared'> }) {
  const { t } = useI18n()
  const toast = useToast()
  const navigate = useNavigate()
  const { folderId = null } = useParams()
  const [params] = useSearchParams()
  const [confirm, setConfirm] = useState(false)
  const search = params.toString()
  const { data, loading, error } = useAsync<Listing>(() => {
    if (mode === 'drive') return api.get(`/browse${qs({ folderId })}`)
    if (mode === 'search') {
      const mb = (v: string | null) => (v ? Math.round(Number(v) * 1024 * 1024) : null)
      return api.get(`/files${qs({ q: params.get('q'), kind: params.get('kind'), accountId: params.get('accountId'), tag: params.get('tag'), from: params.get('from'), to: params.get('to'), minSize: mb(params.get('minMb')), maxSize: mb(params.get('maxMb')) })}`)
    }
    return api.get(`/files?view=${mode}`)
  }, [mode, folderId, search])
  // Unidad vacía y sin almacenamiento: el primer paso es conectar uno (Google Drive es solo una conexión).
  const atRoot = mode === 'drive' && !folderId
  const accounts = useAsync<Account[] | null>(() => (atRoot ? api.get('/accounts') : Promise.resolve(null)), [atRoot])
  const noStorage = atRoot && accounts.data?.length === 0

  const title = useMemo(() => ({ drive: t('Mi unidad'), recent: t('Recientes'), starred: t('Destacados'), trash: t('Papelera'), search: t('Resultados de búsqueda') }[mode]), [mode, t])
  const empty = {
    drive: noStorage
      ? <Empty icon={<Cloud size={40} />} title={t('Conecta dónde guardar tus archivos')} hint={t('En Almacenamiento, pulsa Google Drive y da permiso en la ventana de Google. Es solo una conexión para guardar y pasar archivos: no inicias sesión con Google.')}
          action={<Link className="btn btn-primary" to="/storage"><Database size={16} /> {t('Ir a Almacenamiento')}</Link>} />
      : <Empty icon={<FolderOpen size={40} />} title={folderId ? t('Esta carpeta está vacía') : t('Tu unidad está vacía')} hint={t('Arrastra archivos aquí o usa el botón Subir.')} />,
    recent: <Empty icon={<Clock size={40} />} title={t('Nada reciente')} hint={t('Los archivos que subas o abras aparecerán aquí.')} />,
    starred: <Empty icon={<Star size={40} />} title={t('Sin destacados')} hint={t('Destaca archivos y carpetas para encontrarlos rápido.')} />,
    trash: <Empty icon={<Trash2 size={40} />} title={t('La papelera está vacía')} hint={t('Los elementos eliminados se pueden restaurar desde aquí.')} />,
    search: <Empty icon={<Search size={40} />} title={t('Sin resultados')} hint={t('Prueba con otras palabras o filtros.')} />,
  }[mode]

  return (
    <div className="page">
      <div className="page-head">
        {mode === 'drive' && data?.breadcrumbs?.length ? (
          <nav className="crumbs big" aria-label="breadcrumb">
            {data.role === 'owner' ? <Link to="/">{t('Mi unidad')}</Link> : <Link to="/shared">{t('Compartido')}</Link>}
            {data.breadcrumbs.map((c, i) => (
              <span key={c.id}><ChevronRight size={18} />{i === data.breadcrumbs!.length - 1 ? <b>{c.name}</b> : <Link to={`/folder/${c.id}`}>{c.name}</Link>}</span>
            ))}
          </nav>
        ) : <h1>{title}</h1>}
        {mode === 'search' && params.get('q') && <span className="muted">“{params.get('q')}”</span>}
        {mode === 'drive' && data?.role && data.role !== 'owner' && <span className="chip">{data.role === 'editor' ? t('Puedes editar') : t('Solo lectura')}</span>}
        {mode === 'trash' && !!data?.files.length && <button className="btn btn-danger-soft push" onClick={() => setConfirm(true)}><Trash2 size={16} /> {t('Vaciar papelera')}</button>}
      </div>
      {error && <div className="alert error">{error.message}</div>}
      <FileBrowser mode={mode} folders={data?.folders ?? []} files={data?.files ?? []} role={data?.role ?? 'owner'} folderId={folderId}
        onOpenFolder={(id) => navigate(`/folder/${id}`)} empty={empty} loading={loading} />
      {confirm && <ConfirmDialog title={t('Vaciar papelera')} text={t('Todos los elementos de la papelera se borrarán definitivamente de sus proveedores.')} confirm={t('Vaciar')} danger
        onConfirm={async () => { const r = await api.post<{ errors: string[] }>('/trash/empty'); r.errors.length ? toast(r.errors.join('\n'), 'error') : toast(t('Papelera vaciada')); bus.emit() }} onClose={() => setConfirm(false)} />}
    </div>
  )
}
