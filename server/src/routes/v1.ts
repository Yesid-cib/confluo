import { Router } from 'express'
import { all, logActivity, now, one, run } from '../db.js'
import { requireApiKey } from '../lib/auth.js'
import { newId } from '../lib/crypto.js'
import { h, optId, notFound, q, safeName, str } from '../lib/http.js'
import { loadFile, loadFolder, type FileRow } from '../services/access.js'
import { getAccounts, toView } from '../services/accounts.js'
import { fileView, folderView, purgeFile, sendFile } from '../services/files.js'
import { storageSummary } from '../services/routing.js'
import { multipartUpload } from './uploads.js'

/** Public REST API authenticated with API keys (Authorization: Bearer cfl_...). */
export const v1Router = Router()

v1Router.get('/storage', requireApiKey('storage:read'), (req, res) => {
  res.json({ summary: storageSummary(req.user!.id), accounts: getAccounts(req.user!.id).map(toView).map(({ id, provider, label, totalBytes, usedBytes, availableBytes, status }) => ({ id, provider, label, totalBytes, usedBytes, availableBytes, status })) })
})

v1Router.get('/files', requireApiKey('files:read'), h((req, res) => {
  const folderId = q(req.query.folderId) || null
  if (folderId) loadFolder(req.user!, folderId)
  const text = q(req.query.q)?.slice(0, 200)
  const rows = text
    ? all<FileRow>(`SELECT * FROM files WHERE user_id = ? AND deleted_at IS NULL AND name LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 500`, [req.user!.id, `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`])
    : all<FileRow>(`SELECT * FROM files WHERE user_id = ? AND deleted_at IS NULL AND folder_id IS ? ORDER BY created_at DESC LIMIT 500`, [req.user!.id, folderId])
  const folders = text ? [] : all<any>('SELECT * FROM folders WHERE user_id = ? AND parent_id IS ? AND deleted_at IS NULL ORDER BY name', [req.user!.id, folderId]).map((f) => folderView(f))
  res.json({ folders, files: rows.map((f) => fileView(f, {}, req.user!.id)) })
}))

v1Router.get('/files/:id', requireApiKey('files:read'), h((req, res) => {
  res.json(fileView(loadFile(req.user!, String(req.params.id)).file, {}, req.user!.id))
}))

v1Router.get('/files/:id/content', requireApiKey('files:read'), h(async (req, res) => {
  const { file } = loadFile(req.user!, String(req.params.id))
  await sendFile(req, res, file, { download: true })
}))

v1Router.post('/files', requireApiKey('files:write'), h(async (req, res) => {
  const result = await multipartUpload(req)
  if (result.files.length) logActivity(req.user!.id, 'api.upload', 'api_key', req.apiKey!.id, { files: result.files.length })
  res.status(result.files.length ? 201 : 400).json(result)
}))

v1Router.delete('/files/:id', requireApiKey('files:write'), h(async (req, res) => {
  const { file } = loadFile(req.user!, String(req.params.id), 'owner')
  if (req.query.permanent === '1') await purgeFile(file)
  else run('UPDATE files SET deleted_at = ? WHERE id = ?', [now(), file.id])
  res.json({ ok: true })
}))

v1Router.post('/folders', requireApiKey('files:write'), h((req, res) => {
  const parentId = optId(req.body?.parentId, 'parentId')
  if (parentId) loadFolder(req.user!, parentId, 'owner')
  const id = newId()
  const t = now()
  run('INSERT INTO folders (id, user_id, parent_id, name, created_at, updated_at) VALUES (?,?,?,?,?,?)', [id, req.user!.id, parentId, safeName(str(req.body?.name, 'name')), t, t])
  const row = one<any>('SELECT * FROM folders WHERE id = ?', [id])
  if (!row) throw notFound()
  res.status(201).json(folderView(row))
}))
