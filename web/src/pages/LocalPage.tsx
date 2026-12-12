import { useEffect, useState } from 'react'
import { MonitorSmartphone } from 'lucide-react'
import { api } from '../lib/api'
import { useSession } from '../lib/app'
import { useI18n } from '../lib/i18n'
import { takeLaunchKey } from '../lib/launch'
import { Logo } from '../components/Layout'

// Started once, even if React mounts the page twice: the key works a single time.
let attempt: Promise<boolean> | null = null
function openWithKey() {
  if (!attempt) {
    const key = takeLaunchKey()
    attempt = key ? api.post('/auth/local', { key }).then(() => true, () => false) : Promise.resolve(false)
  }
  return attempt
}

/**
 * Local mode (the desktop app): there is no sign-in. The launcher opens Confluo with a one-time key;
 * without it (an old tab, a bookmark after the session ended) this explains how to open it.
 */
export function LocalPage() {
  const { t, lang, setLang } = useI18n()
  const { refresh } = useSession()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    openWithKey().then((ok) => {
      if (!live) return
      if (ok) void refresh()
      else setFailed(true)
    })
    return () => { live = false }
  }, [refresh])
  if (!failed) return <div className="boot"><span className="spinner" /></div>
  return (
    <div className="auth local-entry">
      <div className="auth-form">
        <button className="link lang-switch" onClick={() => setLang(lang === 'es' ? 'en' : 'es')}>{lang === 'es' ? 'English' : 'Español'}</button>
        <div className="card stack">
          <div className="brand big"><Logo size={40} /> Confluo</div>
          <h2><MonitorSmartphone size={20} /> {t('Ábrelo desde tu equipo')}</h2>
          <p>{t('Confluo se abre desde el menú de aplicaciones de este equipo, o escribiendo confluo en una terminal. No hace falta usuario ni contraseña.')}</p>
          <p className="muted small">{t('Así solo tú, con tu usuario de este equipo, puedes abrirlo: ni otras personas del mismo equipo ni otros dispositivos pueden entrar.')}</p>
        </div>
      </div>
    </div>
  )
}
