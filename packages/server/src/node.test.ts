import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { defineGame } from '@tvgame/game'
import { PROTOCOL_VERSION } from '@tvgame/protocol'
import type { ServerMessage } from '@tvgame/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { createRoomServer } from './index.ts'
import type { RoomServer } from './index.ts'
import { attachWebSocket, clientLogHandler, serveStatic } from './node.ts'
import type { WebSocketOptions } from './node.ts'

const idle = defineGame<{ hostView: null; playerView: null; actions: object; events: object; streams: object }, object>({
  id: 'idle',
  name: 'Idle',
  players: { min: 1, max: 4 },
  setup: () => ({}),
  actions: {},
  views: { host: () => null, player: () => null },
})

let httpServer: http.Server
let rooms: RoomServer
let port: number
let directory: string
let logged: { entry: unknown; remote: string }[]

async function start(options: WebSocketOptions = {}): Promise<void> {
  directory = await mkdtemp(path.join(tmpdir(), 'tvgame-static-'))
  await mkdir(path.join(directory, 'site', 'assets'), { recursive: true })
  await writeFile(path.join(directory, 'site', 'index.html'), '<h1>host</h1>')
  await writeFile(path.join(directory, 'site', 'assets', 'app-abc123.js'), 'console.log(1)')
  await writeFile(path.join(directory, 'secret.txt'), 'outside the served directory')
  logged = []

  rooms = createRoomServer({ games: [idle] })
  const site = serveStatic(path.join(directory, 'site'))
  const app = serveStatic(path.join(directory, 'site'), { prefix: '/j/', fallback: 'index.html' })
  const clientLog = clientLogHandler((entry, remote) => logged.push({ entry, remote }), { maxBytes: 100 })
  httpServer = http.createServer((req, res) => {
    if (req.url === '/log') return clientLog(req, res)
    void (async () => {
      if ((await app(req, res)) || (await site(req, res))) return
      res.writeHead(404).end('not found')
    })()
  })
  attachWebSocket(httpServer, rooms, options)
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
  port = (httpServer.address() as AddressInfo).port
}

beforeEach(() => start())

afterEach(async () => {
  rooms.close()
  httpServer.closeAllConnections()
  await new Promise((resolve) => httpServer.close(resolve))
  await rm(directory, { recursive: true, force: true })
})

/** Opens a socket and resolves with the HTTP status if the upgrade is refused. */
function open(pathname: string, headers: Record<string, string> = {}): Promise<{ ws?: WebSocket; status?: number }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${pathname}`, { headers })
    ws.once('open', () => resolve({ ws }))
    ws.once('unexpected-response', (_req, res) => resolve({ status: res.statusCode }))
    ws.once('error', (error) => {
      if (ws.readyState === ws.CONNECTING) reject(error)
    })
  })
}

function nextMessage(ws: WebSocket): Promise<ServerMessage> {
  return new Promise((resolve) => ws.once('message', (data) => resolve(JSON.parse(String(data)) as ServerMessage)))
}

describe('attachWebSocket', () => {
  it('carries the room protocol over a real socket and derives the join URL from the request', async () => {
    const { ws } = await open('/ws')
    ws!.send(JSON.stringify({ t: 'create', v: PROTOCOL_VERSION }))
    const welcome = await nextMessage(ws!)
    expect(welcome).toMatchObject({ t: 'welcome', role: 'host' })
    if (welcome.t === 'welcome') expect(welcome.join.url).toBe(`http://127.0.0.1:${port}/j/${welcome.code}`)
    ws!.close()
  })

  it('accepts the page origin, refuses foreign browser origins and unknown paths', async () => {
    expect((await open('/ws', { Origin: `http://127.0.0.1:${port}` })).ws).toBeDefined()
    expect((await open('/ws', { Origin: 'https://evil.example' })).status).toBe(403)
    expect((await open('/other')).status).toBe(404)
  })

  it('refuses a Host header that could not be part of a URL', async () => {
    expect((await open('/ws', { Host: 'evil.example/x?y=' })).status).toBe(400)
  })

  it('closes connections that send binary frames', async () => {
    const { ws } = await open('/ws')
    const closed = new Promise<number>((resolve) => ws!.once('close', (code) => resolve(code)))
    ws!.send(Buffer.from([1, 2, 3]))
    expect(await closed).toBe(1003)
  })

  it('refuses frames above the payload limit', async () => {
    const { ws } = await open('/ws')
    const closed = new Promise<number>((resolve) => ws!.once('close', (code) => resolve(code)))
    ws!.send('x'.repeat(70_000))
    expect(await closed).toBe(1009)
  })
})

describe('attachWebSocket with a public origin', () => {
  beforeEach(async () => {
    rooms.close()
    httpServer.closeAllConnections()
    await new Promise((resolve) => httpServer.close(resolve))
    await rm(directory, { recursive: true, force: true })
    await start({ publicOrigin: 'https://play.example', allowedOrigins: ['https://staging.example'] })
  })

  it('uses it for join URLs and as the only accepted browser origin, plus the allow list', async () => {
    const { ws } = await open('/ws', { Origin: 'https://play.example' })
    ws!.send(JSON.stringify({ t: 'create', v: PROTOCOL_VERSION }))
    const welcome = await nextMessage(ws!)
    if (welcome.t !== 'welcome') throw new Error('expected welcome')
    expect(welcome.join.url).toBe(`https://play.example/j/${welcome.code}`)
    expect((await open('/ws', { Origin: 'https://staging.example' })).ws).toBeDefined()
    expect((await open('/ws', { Origin: `http://127.0.0.1:${port}` })).status).toBe(403)
  })
})

describe('serveStatic', () => {
  const get = (pathname: string, init?: RequestInit): Promise<Response> => fetch(`http://127.0.0.1:${port}${pathname}`, init)

  it('serves files with types and cache rules', async () => {
    const index = await get('/')
    expect(index.status).toBe(200)
    expect(index.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(index.headers.get('cache-control')).toBe('no-cache')
    expect(index.headers.get('content-security-policy')).toBe("frame-ancestors 'none'")
    expect(await index.text()).toBe('<h1>host</h1>')

    const asset = await get('/assets/app-abc123.js')
    expect(asset.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(asset.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('falls back to the app shell under its prefix, but not for missing files', async () => {
    expect(await (await get('/j/BCDF')).text()).toBe('<h1>host</h1>')
    expect((await get('/j/assets/missing.js')).status).toBe(404)
    expect((await get('/nope')).status).toBe(404)
  })

  it('does not serve anything outside its directory', async () => {
    for (const attempt of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/assets/../../secret.txt', '/%00']) {
      const response = await new Promise<number>((resolve, reject) => {
        // fetch() normalises dot segments away, so send the raw path.
        const req = http.request({ host: '127.0.0.1', port, path: attempt }, (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        })
        req.on('error', reject)
        req.end()
      })
      expect(response, attempt).toBe(404)
    }
  })

  it('answers byte ranges and HEAD', async () => {
    const part = await get('/assets/app-abc123.js', { headers: { Range: 'bytes=0-6' } })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe('bytes 0-6/14')
    expect(await part.text()).toBe('console')
    const head = await get('/', { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe('13')
    expect((await get('/', { method: 'POST' })).status).toBe(404)
  })
})

describe('clientLogHandler', () => {
  const post = (body: string): Promise<Response> => fetch(`http://127.0.0.1:${port}/log`, { method: 'POST', body })

  it('passes JSON bodies to the sink and refuses anything else', async () => {
    expect((await post('{"msg":"TypeError: x"}')).status).toBe(204)
    expect(logged).toEqual([{ entry: { msg: 'TypeError: x' }, remote: '127.0.0.1' }])
    expect((await post('not json')).status).toBe(400)
    expect((await post(JSON.stringify({ msg: 'x'.repeat(200) }))).status).toBe(413)
    expect((await fetch(`http://127.0.0.1:${port}/log`)).status).toBe(405)
    expect(logged).toHaveLength(1)
  })
})
