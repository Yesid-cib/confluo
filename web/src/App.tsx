import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { useSession } from './lib/app'
import { Layout } from './components/Layout'
import { AuthPage } from './pages/AuthPage'
import { LocalPage } from './pages/LocalPage'
import { FilesPage } from './pages/FilesPage'
import { SharedPage } from './pages/SharedPage'
import { StoragePage } from './pages/StoragePage'
import { DuplicatesPage } from './pages/DuplicatesPage'
import { ActivityPage } from './pages/ActivityPage'
import { ApiPage } from './pages/ApiPage'
import { SettingsPage } from './pages/SettingsPage'
import { PublicPage } from './pages/PublicPage'
import { ReauthGate } from './components/Reauth'

export function App() {
  const { user, server, loading } = useSession()
  const loc = useLocation()
  if (loc.pathname.startsWith('/s/')) return <Routes><Route path="/s/:token" element={<PublicPage />} /></Routes>
  if (loading) return <div className="boot"><span className="spinner" /></div>
  // On this computer (local mode) there is no sign-in: the app opens with the launcher's key.
  if (!user && server?.local) return <LocalPage />
  if (!user) {
    return (
      <Routes>
        <Route path="/register" element={<AuthPage mode="register" />} />
        <Route path="*" element={<AuthPage mode="login" />} />
      </Routes>
    )
  }
  return (
    <>
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<FilesPage mode="drive" />} />
        <Route path="folder/:folderId" element={<FilesPage mode="drive" />} />
        <Route path="recent" element={<FilesPage mode="recent" />} />
        <Route path="starred" element={<FilesPage mode="starred" />} />
        <Route path="trash" element={<FilesPage mode="trash" />} />
        <Route path="search" element={<FilesPage mode="search" />} />
        <Route path="shared" element={<SharedPage />} />
        <Route path="storage" element={<StoragePage />} />
        <Route path="duplicates" element={<DuplicatesPage />} />
        <Route path="activity" element={<ActivityPage />} />
        <Route path="developers" element={<ApiPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="login" element={<Navigate to="/" replace />} />
        <Route path="register" element={<Navigate to="/" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
    <ReauthGate />
    </>
  )
}
