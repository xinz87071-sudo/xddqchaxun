import type { HttpMiddleware } from './middleware.ts'

/** Connect middleware is order-sensitive. Keep that invariant outside Vite. */
export function createHttpMiddlewareAssembly(
  security: HttpMiddleware,
  localData: HttpMiddleware,
  api: HttpMiddleware,
): HttpMiddleware[] {
  return [security, localData, api]
}
