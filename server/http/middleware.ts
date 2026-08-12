import type { IncomingMessage, ServerResponse } from 'node:http'

export type HttpNext = (error?: Error) => void

export type HttpMiddleware = (
  request: IncomingMessage,
  response: ServerResponse,
  next: HttpNext,
) => void | Promise<void>

type SendJson = (response: ServerResponse, status: number, value: unknown) => void

/**
 * Small Connect-compatible runner used by both Vite development and the
 * standalone production server. It intentionally owns the final 404/500 so
 * unclaimed requests never fall through to a development SPA response.
 */
export function createMiddlewareRunner(middlewares: readonly HttpMiddleware[], sendJson: SendJson) {
  return (request: IncomingMessage, response: ServerResponse, next?: HttpNext) => {
    let index = 0
    let completed = false

    const finish = (error?: Error) => {
      if (completed || response.writableEnded) return
      completed = true
      if (next) return next(error)
      if (error) {
        console.error('[http]', request.method, request.url, error)
        sendJson(response, 500, {
          ok: false,
          error: 'internal_server_error',
          message: '服务器暂时无法处理该请求',
        })
        return
      }
      sendJson(response, 404, { ok: false, error: 'endpoint_not_found' })
    }

    const dispatch: HttpNext = (error) => {
      if (completed || response.writableEnded) return
      if (error) return finish(error)
      const middleware = middlewares[index]
      index += 1
      if (!middleware) return finish()
      let advanced = false
      const advance: HttpNext = (nextError) => {
        if (advanced || completed || response.writableEnded) return
        advanced = true
        dispatch(nextError)
      }
      try {
        const result = middleware(request, response, advance)
        void Promise.resolve(result).catch((reason: unknown) => {
          advance(reason instanceof Error ? reason : new Error(String(reason)))
        })
      } catch (reason) {
        advance(reason instanceof Error ? reason : new Error(String(reason)))
      }
    }

    dispatch()
  }
}
