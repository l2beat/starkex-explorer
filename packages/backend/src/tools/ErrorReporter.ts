import { LogEntry } from '@l2beat/backend-tools'
import { Context } from 'koa'
import Rollbar from 'rollbar'

const accessToken = process.env.ROLLBAR_ACCESS_TOKEN
const rollbar = accessToken
  ? new Rollbar({
      accessToken,
      captureUncaught: true,
      captureUnhandledRejections: true,
    })
  : undefined

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function reportError(...args: any[]): void {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
  rollbar?.error(...args)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function reportCriticalError(...args: any[]): void {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
  rollbar?.critical(...args)
}

export function reportLoggedError(entry: LogEntry): void {
  const report = entry.level === 'CRITICAL' ? reportCriticalError : reportError
  report(...[entry.message, entry.error, entry.parameters].filter(isDefined))
}

function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined
}

export function handleServerError(error: Error, ctx: Context) {
  reportError(error, ctx)
}
