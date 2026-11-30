// Standalone server for the TV probe page. No build step, no SDK dependency.
// Usage: npm run probe   (then open the printed LAN URL in the TV browser)
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'

const here = path.dirname(fileURLToPath(import.meta.url))
const publicDir = path.join(here, 'public')
const logFile = process.env.PROBE_LOG ?? path.join(here, '../../logs/probe.jsonl')
const port = Number(process.env.PORT ?? 8790)
const MAX_BODY = 256 * 1024

const MIME = { '.html': 'text/html; charset=utf-8', '.mp4': 'video/mp4', '.js': 'text/javascript; charset=utf-8' }

fs.mkdirSync(path.dirname(logFile), { recursive: true })

function record(entry, remote) {
  const line = { at: new Date().toISOString(), remote, ...entry }
  fs.appendFile(logFile, JSON.stringify(line) + '\n', () => {})
  const brief =
    entry.kind === 'result'
      ? `result  ${entry.id} ka=${entry.ka} failed=${(entry.failed ?? []).length} ua=${entry.ua}`
      : entry.kind === 'beat'
        ? `beat    ${entry.id} ka=${entry.ka} t=${entry.elapsed}s frames=${entry.frames} gaps=${entry.gaps} keys=${entry.keys} ${entry.kaStatus ?? ''}`
        : `${entry.kind ?? 'log'}  ${entry.id ?? ''} ${JSON.stringify(entry).slice(0, 200)}`
  console.log(`[probe ${remote}] ${brief}`)
}

function serveFile(req, res, file) {
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404).end('not found')
      return
    }
    const headers = {
      'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Accept-Ranges': 'bytes',
    }
    // Media elements ask for byte ranges; looping breaks on some engines without them.
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]))
      const end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1
      if (start > end || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end()
        return
      }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 })
      fs.createReadStream(file, { start, end }).pipe(res)
      return
    }
    res.writeHead(200, { ...headers, 'Content-Length': stat.size })
    fs.createReadStream(file).pipe(res)
  })
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const remote = req.socket.remoteAddress ?? '?'
  if (req.method === 'POST' && url.pathname === '/log') {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > MAX_BODY) req.destroy()
      else chunks.push(c)
    })
    req.on('end', () => {
      try {
        record(JSON.parse(Buffer.concat(chunks).toString('utf8')), remote)
        res.writeHead(204).end()
      } catch {
        res.writeHead(400).end('bad json')
      }
    })
    return
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end()
    return
  }
  const name = url.pathname === '/' ? 'index.html' : path.basename(url.pathname)
  serveFile(req, res, path.join(publicDir, name))
})

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 })
wss.on('connection', (ws, req) => {
  const remote = req.socket.remoteAddress ?? '?'
  console.log(`[probe ${remote}] ws open`)
  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(String(data))
      if (msg.t === 'ping') ws.send(JSON.stringify({ t: 'pong', c: msg.c, s: Date.now() }))
    } catch {
      /* ignore malformed frames */
    }
  })
  ws.on('close', () => console.log(`[probe ${remote}] ws close`))
})

server.listen(port, '0.0.0.0', () => {
  console.log(`TV probe listening. Open one of these in the TV browser:`)
  for (const list of Object.values(os.networkInterfaces())) {
    for (const addr of list ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) console.log(`  http://${addr.address}:${port}/`)
    }
  }
  console.log(`Results are appended to ${path.relative(process.cwd(), logFile)}`)
})
