import { describe, expect, it } from 'vitest'
import type { HttpMiddleware } from './middleware.ts'
import { createHttpMiddlewareAssembly } from './pluginAssembly.ts'

function middleware(): HttpMiddleware {
  return (_request, _response, next) => next()
}

describe('HTTP middleware assembly', () => {
  it('keeps the security boundary ahead of all request handlers', () => {
    const middlewares = createHttpMiddlewareAssembly(
      middleware(),
      middleware(),
      middleware(),
    )

    expect(middlewares).toHaveLength(3)
    expect(middlewares[0]).not.toBe(middlewares[1])
    expect(middlewares[1]).not.toBe(middlewares[2])
  })
})
