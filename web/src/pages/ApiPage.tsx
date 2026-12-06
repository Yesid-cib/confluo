import { useState, type FormEvent } from 'react'
import { Copy, KeyRound, Trash2 } from 'lucide-react'
import { api } from '../lib/api'
import { bus, useAsync, useToast } from '../lib/app'
import { ago, date } from '../lib/format'
import { useI18n } from '../lib/i18n'
import { Empty, Field, Modal, copy } from '../components/ui'

interface Key { id: string; name: string; prefix: string; scopes: string[]; lastUsedAt: string | null; expiresAt: string | null; revokedAt: string | null; createdAt: string }

export function ApiPage() {
  const { t } = useI18n()
  const toast = useToast()
  const { data } = useAsync(() => api.get<Key[]>('/keys'), [])
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<string[]>(['files:read', 'files:write'])
  const [days, setDays] = useState('')
  const [created, setCreated] = useState<string | null>(null)
  const [lang, setLang] = useState<'curl' | 'js' | 'py'>('curl')
  const origin = location.origin
  const create = async (e: FormEvent) => {
    e.preventDefault()
    try {
      const r = await api.post<{ key: string }>('/keys', { name, scopes, expiresInDays: Number(days) || undefined })
      setCreated(r.key)
      setName('')
      bus.emit()
    } catch (err) { toast((err as Error).message, 'error') }
  }
  const key = created ?? 'cfl_TU_CLAVE'
  const samples = {
    curl: `# Subir uno o varios archivos (folderId es opcional)
curl -X POST "${origin}/api/v1/files" \\
  -H "Authorization: Bearer ${key}" \\
  -F "folderId=" \\
  -F "file=@foto.jpg" -F "file=@informe.pdf"

# Listar / buscar
curl "${origin}/api/v1/files?q=informe" -H "Authorization: Bearer ${key}"

# Descargar
curl -L "${origin}/api/v1/files/<ID>/content" -H "Authorization: Bearer ${key}" -o salida.bin`,
    js: `const form = new FormData()
form.append('file', new Blob([await fs.promises.readFile('foto.jpg')]), 'foto.jpg')

const res = await fetch('${origin}/api/v1/files', {
  method: 'POST',
  headers: { Authorization: 'Bearer ${key}' },
  body: form,
})
const { files, errors } = await res.json()
console.log(files[0].id, files[0].accountLabel)`,
    py: `import requests

r = requests.post(
    "${origin}/api/v1/files",
    headers={"Authorization": "Bearer ${key}"},
    files=[("file", open("foto.jpg", "rb"))],
)
print(r.json()["files"][0]["accountLabel"])`,
  }
  const toggleScope = (s: string) => setScopes(scopes.includes(s) ? scopes.filter((x) => x !== s) : [...scopes, s])
  return (
    <div className="page">
      <div className="page-head"><h1>{t('API')}</h1></div>
      <div className="grid-cards">
        <form className="card stack" onSubmit={create}>
          <h2>{t('Nueva clave')}</h2>
          <Field label={t('Nombre')}><input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('p. ej. Copia de seguridad del NAS')} required /></Field>
          <div className="field"><span>{t('Permisos')}</span>
            {['files:read', 'files:write', 'storage:read'].map((s) => <label className="check" key={s}><input type="checkbox" checked={scopes.includes(s)} onChange={() => toggleScope(s)} /> <code>{s}</code></label>)}
          </div>
          <Field label={t('Caduca en (días, opcional)')}><input type="number" min={1} value={days} onChange={(e) => setDays(e.target.value)} /></Field>
          <button className="btn btn-primary">{t('Crear clave')}</button>
        </form>
        <div className="card stack">
          <h2>{t('Tus claves')}</h2>
          {!data?.length && <Empty icon={<KeyRound size={32} />} title={t('Aún no hay claves')} />}
          {data?.map((k) => (
            <div className={`list-row ${k.revokedAt ? 'faded' : ''}`} key={k.id}>
              <KeyRound size={16} />
              <span className="grow"><b>{k.name}</b> <code className="small">{k.prefix}…</code><br />
                <small className="muted">{k.scopes.join(', ')} · {k.lastUsedAt ? t('usada {when}', { when: ago(k.lastUsedAt) }) : t('nunca usada')}{k.expiresAt && ` · ${t('caduca')} ${date(k.expiresAt)}`}{k.revokedAt && ` · ${t('revocada')}`}</small>
              </span>
              {!k.revokedAt && <button className="icon-btn danger" title={t('Revocar')} onClick={async () => { await api.del(`/keys/${k.id}`); bus.emit() }}><Trash2 size={16} /></button>}
            </div>
          ))}
        </div>
      </div>
      <div className="card stack">
        <div className="inline"><h2 className="grow">{t('Ejemplos')}</h2>
          <div className="segmented">{(['curl', 'js', 'py'] as const).map((l) => <button key={l} className={lang === l ? 'on' : ''} onClick={() => setLang(l)}>{l === 'curl' ? 'cURL' : l === 'js' ? 'JavaScript' : 'Python'}</button>)}</div>
        </div>
        <div className="code"><button className="icon-btn" onClick={() => copy(samples[lang]).then(() => toast(t('Copiado')))}><Copy size={14} /></button><pre>{samples[lang]}</pre></div>
        <table className="ftable plain small">
          <thead><tr><th>{t('Método')}</th><th>{t('Ruta')}</th><th>{t('Permiso')}</th><th>{t('Descripción')}</th></tr></thead>
          <tbody>
            {[
              ['GET', '/api/v1/files?folderId=&q=', 'files:read', t('Listar o buscar archivos')],
              ['GET', '/api/v1/files/:id', 'files:read', t('Metadatos de un archivo')],
              ['GET', '/api/v1/files/:id/content', 'files:read', t('Descargar (admite Range)')],
              ['POST', '/api/v1/files', 'files:write', t('Subir (multipart, varios archivos)')],
              ['DELETE', '/api/v1/files/:id?permanent=1', 'files:write', t('Enviar a la papelera o borrar')],
              ['POST', '/api/v1/folders', 'files:write', t('Crear carpeta {name, parentId}')],
              ['GET', '/api/v1/storage', 'storage:read', t('Resumen de cuotas por cuenta')],
            ].map(([m, p, s, d]) => <tr key={p + m}><td><code>{m}</code></td><td><code>{p}</code></td><td><code>{s}</code></td><td>{d}</td></tr>)}
          </tbody>
        </table>
      </div>
      {created && (
        <Modal title={t('Copia tu clave ahora')} onClose={() => setCreated(null)} footer={<button className="btn btn-primary" onClick={() => setCreated(null)}>{t('Listo')}</button>}>
          <p className="muted">{t('Por seguridad solo la mostramos una vez. Guardamos únicamente su hash.')}</p>
          <div className="share-row"><input readOnly value={created} onFocus={(e) => e.target.select()} /><button className="icon-btn" onClick={() => copy(created).then(() => toast(t('Copiado')))}><Copy size={16} /></button></div>
        </Modal>
      )}
    </div>
  )
}
