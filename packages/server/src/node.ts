/**
 * Node adapter for the room server: WebSocket transport on `ws`, plus two small HTTP helpers
 * (static files, client log sink) so a host app needs no web framework.
 */
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http'
import path from 'node:path'
import type { Duplex } from 'node:stream'
import type { TLSSocket } from 'node:tls'
import { WebSocketServer } from 'ws'
import type { RawData, WebSocket } from 'ws'
import type { Connection, RoomServer } from './types.ts'

export interface WebSocketOptions {
  /** URL path or paths that accept room connections. Default `/ws`. */
  path?: string | readonly string[]
  /**
   * The one public origin of this deployment, for example `https://play.example.com`.
   * When set it is used for join URLs and is the only browser origin accepted.
   * When unset, the origin is taken from each request, which suits LAN development.
   */
  publicOrigin?: string
  /** Extra browser origins allowed to connect, besides the page's own origin. */
  allowedOrigins?: readonly string[]
  /** Read client address, protocol and host from X-Forwarded-* headers. Enable only behind a proxy you control. */
  trustProxy?: boolean
  /** Largest accepted frame in bytes. Default 64 KiB. */
  maxPayloadBytes?: number
}

export interface WebSocketAttachment {
  close(): void
}

const HOST_HEADER = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?$/

function firstHeader(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value
  return raw?.split(',')[0]?.trim() || undefined
}

function requestOrigin(req: IncomingMessage, options: WebSocketOptions): string | null {
  if (options.publicOrigin) return options.publicOrigin
  const forwardedProto = options.trustProxy ? firstHeader(req.headers['x-forwarded-proto']) : undefined
  const forwardedHost = options.trustProxy ? firstHeader(req.headers['x-forwarded-host']) : undefined
  const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : (req.socket as TLSSocket).encrypted ? 'https' : 'http'
  const host = forwardedHost ?? req.headers.host
  // The host ends up inside the join URL and QR code, so it must look like a host and nothing else.
  if (!host || !HOST_HEADER.test(host)) return null
  return `${proto}://${host}`
}

function remoteAddress(req: IncomingMessage, options: WebSocketOptions): string {
  const forwarded = options.trustProxy ? firstHeader(req.headers['x-forwarded-for']) : undefined
  return forwarded ?? req.socket.remoteAddress ?? 'unknown'
}

function reject(socket: Duplex, status: number, reason: string): void {
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

function toText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data).toString('utf8')
}

function toConnection(ws: WebSocket, address: string): Connection {
  // Without a listener an 'error' event would crash the process; 'close' always follows it.
  ws.on('error', () => {})
  return {
    send(text) {
      if (ws.readyState === ws.OPEN) ws.send(text)
    },
    close(code, reason) {
      ws.close(code, reason)
    },
    get bufferedAmount() {
      return ws.bufferedAmount
    },
    remoteAddress: address,
    onMessage(handler) {
      ws.on('message', (data, isBinary) => {
        if (isBinary) ws.close(1003, 'text frames only')
        else handler(toText(data))
      })
    },
    onClose(handler) {
      ws.on('close', handler)
    },
  }
}

/** Accepts WebSocket upgrades on an existing HTTP server and hands the connections to a room server. */
export function attachWebSocket(httpServer: HttpServer, rooms: RoomServer, options: WebSocketOptions = {}): WebSocketAttachment {
  const paths = new Set(typeof options.path === 'string' ? [options.path] : (options.path ?? ['/ws']))
  const allowed = new Set(options.allowedOrigins ?? [])
  const wss = new WebSocketServer({ noServer: true, maxPayload: options.maxPayloadBytes ?? 64 * 1024, perMessageDeflate: false })

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    let pathname: string
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    } catch {
      return reject(socket, 400, 'Bad Request')
    }
    if (!paths.has(pathname)) {
      // Leave other paths to other upgrade listeners; if we are the only one, answer instead of hanging.
      if (httpServer.listenerCount('upgrade') === 1) reject(socket, 404, 'Not Found')
      return
    }
    const origin = requestOrigin(req, options)
    if (!origin) return reject(socket, 400, 'Bad Request')
    // Browsers always send Origin on WebSocket handshakes. Native clients send none and are let through:
    // there is no ambient credential (cookie) here for a foreign page to abuse, tokens travel in messages.
    const browserOrigin = req.headers.origin
    if (browserOrigin !== undefined && browserOrigin !== origin && !allowed.has(browserOrigin)) {
      return reject(socket, 403, 'Forbidden')
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      rooms.connect(toConnection(ws, remoteAddress(req, options)), { origin })
    })
  }
  httpServer.on('upgrade', onUpgrade)

  return {
    close() {
      httpServer.off('upgrade', onUpgrade)
      for (const ws of wss.clients) ws.terminate()
      wss.close()
    },
  }
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
}

export interface StaticOptions {
  /** URL prefix the directory is mounted at. Must start and end with `/`. Default `/`. */
  prefix?: string
  /** File (relative to the directory) served for paths without a file extension that match nothing. For single-page apps. */
  fallback?: string
  /**
   * Let other pages show these HTML pages in a frame. Off by default, which blocks clickjacking.
   * A TV host screen has nothing to click and may need it: a packaged TV app can show it in a frame.
   */
  allowFraming?: boolean
}

export type HttpHandler = (req: IncomingMessage, res: ServerResponse) => Promise<boolean>

/**
 * Serves files from a directory. Resolves to false if the request is not for this handler,
 * so several can be chained. Hashed files under `assets/` are cached forever, everything else is revalidated.
 */
export function serveStatic(directory: string, options: StaticOptions = {}): HttpHandler {
  const root = path.resolve(directory)
  const prefix = options.prefix ?? '/'

  async function fileAt(relative: string): Promise<{ file: string; size: number } | null> {
    const file = path.resolve(root, relative)
    if (file !== root && !file.startsWith(root + path.sep)) return null
    try {
      const info = await stat(file)
      if (info.isDirectory()) return await fileAt(path.join(relative, 'index.html'))
      return info.isFile() ? { file, size: info.size } : null
    } catch {
      return null
    }
  }

  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false
    let pathname: string
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)
    } catch {
      return false
    }
    if (!pathname.startsWith(prefix) || pathname.includes('\0')) return false
    const relative = pathname.slice(prefix.length)
    let found = await fileAt(relative)
    if (!found && options.fallback && path.extname(relative) === '') found = await fileAt(options.fallback)
    if (!found) return false

    const extension = path.extname(found.file).toLowerCase()
    const headers: Record<string, string | number> = {
      'Content-Type': MIME[extension] ?? 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': /[\\/]assets[\\/]/.test(found.file) ? 'public, max-age=31536000, immutable' : 'no-cache',
      'Accept-Ranges': 'bytes',
    }
    if (extension === '.html') {
      if (!options.allowFraming) headers['Content-Security-Policy'] = "frame-ancestors 'none'"
      headers['Referrer-Policy'] = 'no-referrer'
    }
    // Media elements request byte ranges.
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, found.size - Number(range[2]))
      const end = range[1] && range[2] ? Math.min(Number(range[2]), found.size - 1) : found.size - 1
      if (start > end || start >= found.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${found.size}` }).end()
        return true
      }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${found.size}`, 'Content-Length': end - start + 1 })
      if (req.method === 'HEAD') res.end()
      else createReadStream(found.file, { start, end }).pipe(res)
      return true
    }
    res.writeHead(200, { ...headers, 'Content-Length': found.size })
    if (req.method === 'HEAD') res.end()
    else createReadStream(found.file).pipe(res)
    return true
  }
}

export interface ClientLogOptions {
  /** Largest accepted body in bytes. Default 64 KiB. */
  maxBytes?: number
  /** Entries accepted per address per minute. Default 120. */
  perMinutePerAddress?: number
  trustProxy?: boolean
}

/**
 * Accepts `POST` bodies of JSON from clients and passes them to `sink`. TV browsers have no devtools,
 * so hosts report their errors here. Treat everything received as untrusted text.
 */
export function clientLogHandler(sink: (entry: unknown, remote: string) => void, options: ClientLogOptions = {}): (req: IncomingMessage, res: ServerResponse) => void {
  const maxBytes = options.maxBytes ?? 64 * 1024
  const perMinute = options.perMinutePerAddress ?? 120
  const windows = new Map<string, { start: number; count: number }>()

  return (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end()
      return
    }
    const remote = (options.trustProxy ? firstHeader(req.headers['x-forwarded-for']) : undefined) ?? req.socket.remoteAddress ?? 'unknown'
    const now = Date.now()
    if (windows.size > 10_000) windows.clear()
    let window = windows.get(remote)
    if (!window || now - window.start >= 60_000) {
      window = { start: now, count: 0 }
      windows.set(remote, window)
    }
    if (++window.count > perMinute) {
      res.writeHead(429).end()
      req.resume()
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    let tooLarge = false
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > maxBytes) tooLarge = true
      else chunks.push(chunk)
    })
    req.on('end', () => {
      if (tooLarge) {
        res.writeHead(413).end()
        return
      }
      try {
        sink(JSON.parse(Buffer.concat(chunks).toString('utf8')), remote)
        res.writeHead(204).end()
      } catch {
        res.writeHead(400).end()
      }
    })
    req.on('error', () => res.destroy())
  }
}
