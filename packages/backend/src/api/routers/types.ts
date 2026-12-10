import { Context, Request } from 'koa'
import { z } from 'zod'

interface ParsedRequest extends Request {
  body?: unknown
}

interface ParsedContext extends Context {
  request: ParsedRequest
}

interface ParsedParts {
  params?: Context['params']
  query?: unknown
  request?: { body?: unknown }
}

export function withTypedContext<T extends z.ZodObject>(
  parser: T,
  handler: (ctx: ParsedContext & z.infer<T>) => Promise<void>
) {
  return async (ctx: Context) => {
    const parseResult = parser.safeParse({
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      params: ctx.params,

      query: ctx.query,

      request: ctx.request,
    })
    if (!parseResult.success) {
      ctx.status = 400
      ctx.body = { issues: parseResult.error.issues }
      return
    }
    const parsed = parseResult.data as ParsedParts
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    ctx.params = parsed.params
    ctx.request.body = parsed.request?.body
    Object.defineProperty(ctx, 'query', { value: parsed.query })
    await handler(ctx as ParsedContext & z.infer<T>)
  }
}
