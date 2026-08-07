import type { IncomingMessage, ServerResponse } from 'node:http'
import { SiteAuthError } from '../siteAuth.ts'

const PRIVATE_DATA_CACHE_CONTROL = 'private, max-age=30, stale-while-revalidate=30'

function jsonBody(value: unknown) {
  return Buffer.from(JSON.stringify(value, null, 2))
}

function appendVary(res: ServerResponse, token: string) {
  const current = String(res.getHeader('Vary') || '')
  const values = current.split(',').map((value) => value.trim()).filter(Boolean)
  if (!values.some((value) => value.toLowerCase() === token.toLowerCase())) values.push(token)
  res.setHeader('Vary', values.join(', '))
}

function writeJson(res: ServerResponse, status: number, body: Buffer, cacheControl: string) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Content-Length', String(body.length))
  res.setHeader('Cache-Control', cacheControl)
  res.end(body)
}

export function sendJson(res: ServerResponse, status: number, value: unknown) {
  writeJson(res, status, jsonBody(value), 'no-store')
}

export function sendPrivateJson(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  value: unknown,
) {
  if ((req.method || 'GET').toUpperCase() !== 'GET') return sendJson(res, status, value)
  appendVary(res, 'Cookie')
  writeJson(res, status, jsonBody(value), PRIVATE_DATA_CACHE_CONTROL)
}

export function sendAuthError(res: ServerResponse, error: unknown) {
  if (error instanceof SiteAuthError) {
    return sendJson(res, error.status, { ok: false, error: error.code, message: error.message })
  }
  throw error
}

export function sendXlsx(res: ServerResponse, body: Buffer, filename: string) {
  res.statusCode = 200
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Length', String(body.length))
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`)
  res.setHeader('Cache-Control', 'no-store')
  res.end(body)
}
