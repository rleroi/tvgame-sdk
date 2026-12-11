/**
 * Demo server: one process that runs the room server with the example games and serves
 * the TV page (/), the phone page (/j/) and the TV probe (/probe/).
 *
 * Environment:
 *   PORT           listen port, default 8787
 *   PUBLIC_ORIGIN  the public https origin in production, e.g. https://play.example.com.
 *                  Leave unset on a LAN: the origin is then taken from each request.
 *   TRUST_PROXY    set to 1 behind a reverse proxy you control (reads X-Forwarded-* headers)
 *   LOG_DIR        where client error reports are written, default ./logs
 *   DEBUG          set to 1 for debug-level room logs
 */
import { appendFile, existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import type { Duplex } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { flap } from '@tvgame/example-flap/logic'
import { pictionary } from '@tvgame/example-pictionary/logic'
import { quiz } from '@tvgame/example-quiz/logic'
import { reaction } from '@tvgame/example-reaction/logic'
import { snakes } from '@tvgame/example-snakes/logic'
import { createRoomServer } from '@tvgame/server'
import { attachWebSocket, clientLogHandler, serveStatic } from '@tvgame/server/node'
import { WebSocketServer } from 'ws'

const here = path.dirname(fileURLToPath(import.meta.url))
const port = Number(process.env.PORT ?? 8787)
const publicOrigin = process.env.PUBLIC_ORIGIN || undefined
const trustProxy = process.env.TRUST_PROXY === '1'
const debug = process.env.DEBUG === '1'
const logDir = path.resolve(process.env.LOG_DIR ?? 'logs')

/** Finds a directory whether this file runs from source (server/) or from the build (dist/server/). */
function locate(what: string, marker: string, candidates: string[]): string {
  const found = candidates.find((dir) => existsSync(path.join(dir, marker)))
  if (!found) throw new Error(`Cannot find ${what}. Looked in: ${candidates.join(', ')}. Run "npm run build" first.`)
  return found
}
const webRoot = locate('the built web apps', 'host/index.html', [process.env.WEB_ROOT ?? '', path.join(here, '../dist'), path.join(here, '..')].filter(Boolean))
const probeRoot = [path.join(here, '../../probe/public'), path.join(here, '../../../probe/public')].find((dir) => existsSync(path.join(dir, 'index.html')))

// ----- rooms -----------------------------------------------------------------

const rooms = createRoomServer({
  games: [quiz, pictionary, snakes, reaction, flap],
  log(entry) {
    if (entry.level === 'debug' && !debug) return
    const { level, msg, ...rest } = entry
    console.log(`${new Date().toISOString()} ${level.padEnd(5)} ${msg} ${Object.keys(rest).length > 0 ? JSON.stringify(rest) : ''}`)
  },
})

// ----- http ------------------------------------------------------------------

mkdirSync(logDir, { recursive: true })
const clientLog = clientLogHandler(
  (entry, remote) => {
    // Client reports are untrusted text: store them as data, print only a bounded, single-line summary.
    const line = JSON.stringify({ at: new Date().toISOString(), remote, entry })
    appendFile(path.join(logDir, 'client.jsonl'), `${line}\n`, () => {})
    console.log(`${new Date().toISOString()} client ${remote} ${line.slice(0, 300).replace(/[\r\n]/g, ' ')}`)
  },
  { trustProxy },
)

// The TV page may be framed: a packaged TV app shows it inside its own shell page. It has nothing to click.
const hostPage = serveStatic(path.join(webRoot, 'host'), { allowFraming: true })
const controllerPage = serveStatic(path.join(webRoot, 'controller'), { prefix: '/j/', fallback: 'index.html' })
const probePage = probeRoot ? serveStatic(probeRoot, { prefix: '/probe/' }) : null

const server = createServer((req, res) => {
  const pathname = (req.url ?? '/').split('?')[0]!
  if (pathname === '/healthz') {
    // Readable from any origin: packaged TV apps (file:// origin) poll it to learn when the server is up.
    res
      .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' })
      .end(JSON.stringify({ ok: true, ...rooms.stats() }))
    return
  }
  if (pathname === '/api/clientlog' || pathname === '/probe/log') return clientLog(req, res)
  if (pathname === '/favicon.ico') {
    // No icon yet; answer quietly so every page load does not log a 404.
    res.writeHead(204, { 'Cache-Control': 'public, max-age=86400' }).end()
    return
  }
  if (pathname === '/j' || pathname === '/probe') {
    res.writeHead(308, { Location: `${pathname}/` }).end()
    return
  }
  void (async () => {
    try {
      if (probePage && (await probePage(req, res))) return
      if ((await controllerPage(req, res)) || (await hostPage(req, res))) return
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found')
    } catch (error) {
      console.error(error)
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }
  })()
})

// ----- websockets ------------------------------------------------------------

attachWebSocket(server, rooms, { path: '/ws', publicOrigin, trustProxy })

// The probe page measures round trips against a bare echo, separate from the room protocol.
const probeSockets = new WebSocketServer({ noServer: true, maxPayload: 4096 })
probeSockets.on('connection', (ws) => {
  ws.on('error', () => {})
  ws.on('message', (data) => {
    try {
      const message = JSON.parse(String(data)) as { t?: unknown; c?: unknown }
      if (message.t === 'ping' && typeof message.c === 'number') ws.send(JSON.stringify({ t: 'pong', c: message.c, s: Date.now() }))
    } catch {
      /* ignore malformed frames */
    }
  })
})
server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
  const pathname = (req.url ?? '').split('?')[0]
  if (pathname === '/probe/ws') probeSockets.handleUpgrade(req, socket, head, (ws) => probeSockets.emit('connection', ws, req))
  // '/ws' belongs to the room server's own listener; anything else is nobody's and must not be left hanging.
  else if (pathname !== '/ws') socket.destroy()
})

// ----- start and stop ------------------------------------------------------------

server.listen(port, () => {
  console.log(`tvgame demo listening on port ${port}`)
  if (publicOrigin) {
    console.log(`  TV:    ${publicOrigin}/`)
  } else {
    console.log('  Open one of these on the TV (phones join from the QR code shown there):')
    for (const addresses of Object.values(networkInterfaces())) {
      for (const address of addresses ?? []) {
        if (address.family === 'IPv4' && !address.internal) console.log(`    http://${address.address}:${port}/`)
      }
    }
    console.log(`    http://localhost:${port}/   (this computer only)`)
  }
})

function shutdown(): void {
  console.log('shutting down')
  rooms.close()
  for (const ws of probeSockets.clients) ws.terminate()
  server.close(() => process.exit(0))
  server.closeAllConnections()
  setTimeout(() => process.exit(0), 2000).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
