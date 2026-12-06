import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { api } from './api'
import { bus } from './app'
import { translate as t } from './i18n'

export interface UploadJob {
  id: number; name: string; size: number; loaded: number; status: 'queued' | 'uploading' | 'done' | 'error' | 'cancelled'
  error?: string; account?: string; xhr?: XMLHttpRequest; speed?: number
}

interface Ctx { jobs: UploadJob[]; enqueue: (files: File[], folderId: string | null) => void; cancel: (id: number) => void; clear: () => void; retry: (id: number) => void }
const UploadCtx = createContext<Ctx>(null as unknown as Ctx)
const PARALLEL = 3

export function UploadProvider({ children }: { children: ReactNode }) {
  const [jobs, setJobs] = useState<UploadJob[]>([])
  const queue = useRef<{ id: number; file: File; folderId: string | null; relPath: string }[]>([])
  const sources = useRef(new Map<number, { file: File; folderId: string | null; relPath: string }>())
  const active = useRef(0)
  const seq = useRef(0)
  const folderCache = useRef(new Map<string, Promise<string | null>>())

  const patch = (id: number, p: Partial<UploadJob>) => setJobs((js) => js.map((j) => (j.id === id ? { ...j, ...p } : j)))

  const ensureFolder = (parentId: string | null, relPath: string) => {
    const dir = relPath.split('/').slice(0, -1).join('/')
    if (!dir) return Promise.resolve(parentId)
    const key = `${parentId}|${dir}`
    if (!folderCache.current.has(key)) {
      folderCache.current.set(key, api.post<{ folderId: string }>('/folders/ensure-path', { parentId, path: dir }).then((r) => r.folderId))
    }
    return folderCache.current.get(key)!
  }

  const pump = useCallback(() => {
    while (active.current < PARALLEL && queue.current.length) {
      const next = queue.current.shift()!
      active.current++
      run(next).finally(() => {
        active.current--
        if (!queue.current.length && active.current === 0) {
          folderCache.current.clear()
          bus.emit()
        }
        pump()
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const run = async ({ id, file, folderId, relPath }: { id: number; file: File; folderId: string | null; relPath: string }) => {
    let target: string | null
    try {
      target = await ensureFolder(folderId, relPath)
    } catch (e) {
      patch(id, { status: 'error', error: (e as Error).message })
      return
    }
    await new Promise<void>((resolve) => {
      const xhr = new XMLHttpRequest()
      const started = Date.now()
      xhr.open('POST', `/api/uploads${target ? `?folderId=${target}` : ''}`)
      xhr.setRequestHeader('x-confluo', '1')
      xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name))
      xhr.setRequestHeader('content-type', file.type || 'application/octet-stream')
      xhr.upload.onprogress = (e) => patch(id, { loaded: e.loaded, speed: e.loaded / Math.max(0.5, (Date.now() - started) / 1000) })
      xhr.onload = () => {
        let body: any = null
        try { body = JSON.parse(xhr.responseText) } catch { /* empty */ }
        if (xhr.status >= 200 && xhr.status < 300) patch(id, { status: 'done', loaded: file.size, account: body?.accountLabel, xhr: undefined })
        else patch(id, { status: 'error', error: body?.message ?? `HTTP ${xhr.status}`, xhr: undefined })
        resolve()
      }
      xhr.onerror = () => { patch(id, { status: 'error', error: t('Error de red'), xhr: undefined }); resolve() }
      xhr.onabort = () => { patch(id, { status: 'cancelled', xhr: undefined }); resolve() }
      patch(id, { status: 'uploading', xhr })
      xhr.send(file)
    })
  }

  const enqueue = useCallback((files: File[], folderId: string | null) => {
    if (!files.length) return
    const added: UploadJob[] = files.map((file) => {
      const id = ++seq.current
      const relPath = (file as any).webkitRelativePath || file.name
      queue.current.push({ id, file, folderId, relPath })
      sources.current.set(id, { file, folderId, relPath })
      return { id, name: relPath, size: file.size, loaded: 0, status: 'queued' }
    })
    setJobs((js) => [...js, ...added])
    pump()
  }, [pump])

  const cancel = (id: number) => {
    const before = queue.current.length
    queue.current = queue.current.filter((q) => q.id !== id)
    if (queue.current.length !== before) patch(id, { status: 'cancelled' })
    setJobs((js) => { js.find((j) => j.id === id)?.xhr?.abort(); return js })
  }
  const retry = (id: number) => {
    const src = sources.current.get(id)
    if (!src) return
    patch(id, { status: 'queued', loaded: 0, error: undefined })
    queue.current.push({ id, ...src })
    pump()
  }
  const clear = () => setJobs((js) => js.filter((j) => j.status === 'uploading' || j.status === 'queued'))

  return <UploadCtx.Provider value={{ jobs, enqueue, cancel, clear, retry }}>{children}</UploadCtx.Provider>
}

export const useUploads = () => useContext(UploadCtx)
