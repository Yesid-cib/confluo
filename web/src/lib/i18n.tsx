import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import { en } from './i18n-en'

export type Lang = 'es' | 'en'
let current: Lang = (localStorage.getItem('confluo.lang') as Lang) || (navigator.language?.startsWith('es') ? 'es' : 'en')
export const getLang = () => current

/** Spanish is the source language; English strings come from a lookup table keyed by the Spanish text. */
export function translate(text: string, vars?: Record<string, string | number>) {
  let out = current === 'en' ? (en[text] ?? text) : text
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v))
  return out
}

const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void; t: typeof translate }>({ lang: current, setLang: () => undefined, t: translate })

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setState] = useState<Lang>(current)
  const setLang = useCallback((l: Lang) => {
    current = l
    localStorage.setItem('confluo.lang', l)
    document.documentElement.lang = l
    setState(l)
  }, [])
  // `t` changes identity with the language so memoized children re-render.
  const t = useCallback((text: string, vars?: Record<string, string | number>) => translate(text, vars), [lang])
  return <Ctx.Provider value={{ lang, setLang, t }}>{children}</Ctx.Provider>
}

export const useI18n = () => useContext(Ctx)
