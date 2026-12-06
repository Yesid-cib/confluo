import type { NextFunction, Request, RequestHandler, Response } from 'express'

export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code)
  }
}

export const badRequest = (msg: string, code = 'BAD_REQUEST') => new HttpError(400, code, msg)
export const notFound = (what = 'Resource') => new HttpError(404, 'NOT_FOUND', `${what} not found`)
export const forbidden = (msg = 'You do not have access to this resource') => new HttpError(403, 'FORBIDDEN', msg)

export type Handler = (req: Request, res: Response, next: NextFunction) => unknown
export const h = (fn: Handler): RequestHandler => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next)
}

/** Tiny validation helpers instead of a schema library. */
export function str(v: unknown, field: string, opts: { min?: number; max?: number; optional?: boolean } = {}): string {
  if (v === undefined || v === null || v === '') {
    if (opts.optional) return ''
    throw badRequest(`${field} is required`, 'VALIDATION')
  }
  if (typeof v !== 'string') throw badRequest(`${field} must be text`, 'VALIDATION')
  const s = v.trim()
  if (opts.min !== undefined && s.length < opts.min) throw badRequest(`${field} must have at least ${opts.min} characters`, 'VALIDATION')
  if (s.length > (opts.max ?? 1000)) throw badRequest(`${field} is too long`, 'VALIDATION')
  return s
}

export function optNum(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null
  const n = Number(v)
  if (!Number.isFinite(n)) throw badRequest('Invalid number', 'VALIDATION')
  return n
}

export function ids(v: unknown, field = 'ids'): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw badRequest(`${field} must be a list`, 'VALIDATION')
  return [...new Set(v as string[])].slice(0, 1000)
}

/** Optional id from a JSON body: a non-empty string or nothing. Anything else is a client error, not a 500. */
export function optId(v: unknown, field = 'id'): string | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string' || v.length > 100) throw badRequest(`${field} must be a string`, 'VALIDATION')
  return v
}

export const q = (v: unknown) => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : undefined)

export function safeName(name: string) {
  const cleaned = name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069/\\]/g, '_').trim().slice(0, 240)
  if (!cleaned || cleaned === '.' || cleaned === '..') throw badRequest('Invalid name', 'VALIDATION')
  return cleaned
}

export function contentDisposition(type: 'inline' | 'attachment', name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}
