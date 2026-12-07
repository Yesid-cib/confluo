import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { App } from './App'
import { SessionProvider, ToastProvider } from './lib/app'
import { I18nProvider } from './lib/i18n'
import { UploadProvider } from './lib/uploads'
import { installRipples } from './lib/effects'
import './styles.css'

installRipples()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      <BrowserRouter>
        <ToastProvider>
          <SessionProvider>
            <UploadProvider>
              <App />
            </UploadProvider>
          </SessionProvider>
        </ToastProvider>
      </BrowserRouter>
    </I18nProvider>
  </StrictMode>,
)
