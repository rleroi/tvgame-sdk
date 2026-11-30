export interface ReportedError {
  at: number
  message: string
  source?: string
}

export interface ErrorReporterOptions {
  /** URL that accepts JSON POSTs, for example `/api/clientlog`. Omit to only collect locally. */
  url?: string
  /** Label sent with each report, for example `host` or `controller`. */
  app: string
  /** Reports sent per page load at most. Default 20. */
  max?: number
}

const recent: ReportedError[] = []
const listeners: (() => void)[] = []
let reporter: ((message: string, source?: string) => void) | null = null

/** Errors seen on this page, newest last. For the debug overlay. */
export function recentErrors(): readonly ReportedError[] {
  return recent
}

export function onErrorsChanged(listener: () => void): () => void {
  listeners.push(listener)
  return () => {
    const index = listeners.indexOf(listener)
    if (index >= 0) listeners.splice(index, 1)
  }
}

/** Records an error and sends it to the server if a reporter is installed. */
export function reportError(error: unknown, source?: string): void {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  if (reporter) reporter(message, source)
  else remember(message, source)
}

function remember(message: string, source?: string): void {
  const entry: ReportedError = { at: Date.now(), message }
  if (source !== undefined) entry.source = source
  recent.push(entry)
  if (recent.length > 20) recent.shift()
  for (const listener of listeners.slice()) listener()
}

/**
 * Sends uncaught errors to the server. TV browsers have no devtools, so this is how a host
 * screen's failures become visible. Call once at startup.
 */
export function installErrorReporter(options: ErrorReporterOptions): void {
  const max = options.max ?? 20
  const seen: Record<string, true> = {}
  let sent = 0

  reporter = (message, source) => {
    remember(message, source)
    const key = `${message}@${source ?? ''}`
    if (!options.url || seen[key] || sent >= max) return
    seen[key] = true
    sent++
    try {
      const request = new XMLHttpRequest()
      request.open('POST', options.url, true)
      request.setRequestHeader('Content-Type', 'application/json')
      request.send(
        JSON.stringify({
          kind: 'client-error',
          app: options.app,
          message: message.slice(0, 500),
          source: source ? source.slice(0, 200) : undefined,
          page: location.pathname,
          ua: navigator.userAgent,
        }),
      )
    } catch {
      /* reporting must never throw */
    }
  }

  window.addEventListener('error', (event) => {
    // Cross-origin scripts injected by some TV browsers surface as a bare "Script error." with no location.
    // They are not ours and say nothing useful.
    if (event.message === 'Script error.' && !event.filename) return
    reporter?.(event.message || 'error', event.filename ? `${event.filename}:${event.lineno}` : undefined)
  })
  window.addEventListener('unhandledrejection', (event) => {
    const reason: unknown = (event as PromiseRejectionEvent).reason
    reporter?.(reason instanceof Error ? `${reason.name}: ${reason.message}` : `Unhandled rejection: ${String(reason)}`)
  })
}
