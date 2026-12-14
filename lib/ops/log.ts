/**
 * Structured logs: one JSON object per line (time, level, msg, plus fields), ready for
 * CloudWatch, Grafana Loki or any log shipper. LOG_FORMAT=pretty prints plain text for
 * local reading. Errors are also sent to Sentry when it has been initialised.
 */
type Level = "debug" | "info" | "warn" | "error"
type Fields = Record<string, unknown>

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 }
const minLevel = ORDER[(process.env.LOG_LEVEL as Level) ?? "info"] ?? ORDER.info
const pretty = process.env.LOG_FORMAT === "pretty"

let errorSink: ((error: unknown, fields: Fields) => void) | null = null

/** Lets the Sentry setup receive logged errors without this module importing Sentry. */
export function setErrorSink(sink: (error: unknown, fields: Fields) => void) {
  errorSink = sink
}

function serialiseError(error: unknown) {
  if (error instanceof Error) return { name: error.name, message: error.message, stack: error.stack }
  return { message: String(error) }
}

function write(level: Level, msg: string, fields: Fields = {}) {
  if (ORDER[level] < minLevel) return
  const { error, ...rest } = fields
  if (level === "error" && error !== undefined) errorSink?.(error, { msg, ...rest })
  const entry = { time: new Date().toISOString(), level, msg, ...rest, ...(error !== undefined ? { error: serialiseError(error) } : {}) }
  const out = level === "error" || level === "warn" ? process.stderr : process.stdout
  if (pretty) {
    const extra = Object.keys(rest).length ? ` ${JSON.stringify(rest)}` : ""
    out.write(`${entry.time} ${level.toUpperCase()} ${msg}${extra}${error !== undefined ? `\n${serialiseError(error).stack ?? serialiseError(error).message}` : ""}\n`)
  } else {
    out.write(`${JSON.stringify(entry)}\n`)
  }
}

export const log = {
  debug: (msg: string, fields?: Fields) => write("debug", msg, fields),
  info: (msg: string, fields?: Fields) => write("info", msg, fields),
  warn: (msg: string, fields?: Fields) => write("warn", msg, fields),
  error: (msg: string, fields?: Fields) => write("error", msg, fields),
}
