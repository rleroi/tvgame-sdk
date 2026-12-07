import { defineGame, v } from '@tvgame/game'
import { createRoomServer } from '@tvgame/server'
import type { RoomServer, RoomServerOptions } from '@tvgame/server'
import { createManualClock, createMemoryNetwork } from '@tvgame/server/testing'
import type { ManualClock, MemoryNetwork } from '@tvgame/server/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { connect, createGameHandle, LINK_BAD_MS, LINK_SLOW_MS } from './index.ts'
import type { ClientError, ConnectOptions, RoomClient, StorageLike, TimerApi } from './index.ts'

interface HitContract {
  hostView: { count: number; names: string[] }
  playerView: { mine: number }
  actions: { hit: undefined; ink: { n: number }; wipe: undefined }
  events: { pop: { by: string } }
  streams: { trail: number }
}

const hit = defineGame<HitContract, { hits: Record<string, number> }>({
  id: 'hit',
  name: 'Hit',
  players: { min: 1, max: 4 },
  setup: () => ({ hits: {} }),
  actions: {
    hit: {
      input: v.none(),
      run(state, ctx) {
        state.hits[ctx.player.id] = (state.hits[ctx.player.id] ?? 0) + 1
        ctx.emit('pop', { by: ctx.player.name })
      },
    },
    ink: { input: v.object({ n: v.int(0, 99) }), run: (_state, ctx, p) => void ctx.append('trail', p.n) },
    wipe: { input: v.none(), run: (_state, ctx) => ctx.resetStream('trail') },
  },
  streams: { trail: { to: 'host' } },
  views: {
    host: (state, ctx) => ({ count: Object.values(state.hits).reduce((a, b) => a + b, 0), names: ctx.players.map((p) => p.name) }),
    player: (state, _ctx, player) => ({ mine: state.hits[player.id] ?? 0 }),
  },
})

let server: RoomServer
let clock: ManualClock
let network: MemoryNetwork
const opened: RoomClient[] = []

function boot(options: Partial<RoomServerOptions> = {}): void {
  clock = createManualClock()
  server = createRoomServer({ games: [hit], clock, ...options })
  network = createMemoryNetwork(server, clock)
}

afterEach(() => {
  for (const client of opened.splice(0)) client.close()
  server.close()
})

function memory(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data = { ...initial }
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => void (data[key] = value),
    removeItem: (key) => void delete data[key],
  }
}

function open(options: Partial<ConnectOptions> & Pick<ConnectOptions, 'role'>): RoomClient {
  const client = connect({ url: 'ws://tv.test/ws', WebSocket: network.WebSocket, timers: clock, storage: memory(), ...options })
  opened.push(client)
  clock.advance(0)
  return client
}

/** A host and two players, game running. */
function table() {
  const hostStorage = memory()
  const host = open({ role: 'host', storage: hostStorage })
  const annStorage = memory()
  const ann = open({ role: 'player', code: host.code!, name: 'Ann', storage: annStorage })
  const bob = open({ role: 'player', code: host.code!, name: 'Bob' })
  ann.lobby.start()
  return { host, ann, bob, hostStorage, annStorage }
}

describe('connect', () => {
  it('opens a room as host and exposes join info', () => {
    boot()
    const statuses: string[] = []
    const host = connect({ url: 'ws://tv.test/ws', role: 'host', WebSocket: network.WebSocket, timers: clock, storage: memory() })
    opened.push(host)
    host.on('status', (s) => statuses.push(s))
    expect(host.status).toBe('connecting')
    clock.advance(0)
    expect(statuses).toEqual(['open'])
    expect(host.code).toMatch(/^[A-Z]{4}$/)
    expect(host.join!.url).toBe(`http://tv.test/j/${host.code}`)
    expect(host.join!.qr.length).toBeGreaterThan(20)
    expect(host.games.map((g) => g.id)).toEqual(['hit'])
    expect(host.room).toMatchObject({ phase: 'lobby', players: [] })
    expect(host.playerId).toBeNull()
  })

  it('joins as player, with a lowercase code, and knows who it is', () => {
    boot()
    const host = open({ role: 'host' })
    const ann = open({ role: 'player', code: host.code!.toLowerCase(), name: 'Ann' })
    expect(ann.status).toBe('open')
    expect(ann.playerId).toBe('p1')
    expect(ann.me).toEqual({ id: 'p1', name: 'Ann', connected: true, vip: true, playing: true })
    expect(host.room!.players.map((p) => p.name)).toEqual(['Ann'])
  })

  it('delivers views, events and streams, and clears them when the game ends', () => {
    boot()
    const { host, ann, bob } = table()
    const events: unknown[] = []
    host.on('event', (name, data, game) => events.push([name, data, game]))
    expect(host.view).toEqual({ game: 'hit', data: { count: 0, names: ['Ann', 'Bob'] } })
    expect(bob.act('hit')).toBe(true)
    expect(host.view!.data).toMatchObject({ count: 1 })
    expect(bob.view!.data).toEqual({ mine: 1 })
    expect(ann.view!.data).toEqual({ mine: 0 })
    expect(events).toEqual([['pop', { by: 'Bob' }, 'hit']])

    ann.act('ink', { n: 1 })
    ann.act('ink', { n: 2 })
    expect(host.stream('trail')).toEqual([1, 2])
    expect(ann.stream('trail')).toEqual([])

    const views: unknown[] = []
    host.on('view', (view) => views.push(view))
    ann.lobby.end()
    expect(host.room!.phase).toBe('lobby')
    expect(views).toEqual([null])
    expect(host.view).toBeNull()
    expect(host.stream('trail')).toEqual([])
  })

  it('reports non-fatal errors without disconnecting', () => {
    boot()
    const { bob } = table()
    const errors: ClientError[] = []
    bob.on('error', (error) => errors.push(error))
    bob.lobby.end()
    expect(errors).toEqual([{ code: 'NOT_ALLOWED', msg: 'Only the first player can do that.', fatal: false }])
    expect(bob.status).toBe('open')
  })
})

describe('game handle', () => {
  it('scopes views, events and streams to one game and replays state to late subscribers', () => {
    boot()
    const { host, ann, bob } = table()
    ann.act('ink', { n: 5 })
    const hostGame = createGameHandle<HitContract, 'host'>(host, 'hit')
    const annGame = createGameHandle<HitContract, 'player'>(ann, 'hit')
    const other = createGameHandle<HitContract, 'host'>(host, 'other-game')

    const seen: unknown[] = []
    hostGame.onView((view) => seen.push(['view', view.count]))
    hostGame.onEvent('pop', (data) => seen.push(['pop', data.by]))
    hostGame.onStream('trail', (items, reset) => seen.push(['trail', [...items], reset]))
    other.onView(() => seen.push('wrong game'))
    expect(seen).toEqual([
      ['view', 0],
      ['trail', [5], true],
    ])

    expect(annGame.act('hit')).toBe(true)
    expect(hostGame.act('hit')).toBe(false)
    annGame.act('ink', { n: 6 })
    expect(seen.slice(2)).toEqual([
      ['pop', 'Ann'],
      ['view', 1],
      ['trail', [6], false],
    ])
    expect(annGame.me()!.name).toBe('Ann')
    expect(hostGame.players().map((p) => p.name)).toEqual(['Ann', 'Bob'])
    expect(other.view()).toBeUndefined()

    hostGame.dispose()
    bob.act('hit')
    expect(seen).toHaveLength(5)
  })
})

describe('reconnecting', () => {
  it('resumes after a network drop with the same seat, a fresh view and no duplicated stream items', () => {
    boot()
    const { host, ann, bob } = table()
    ann.act('ink', { n: 1 })
    const statuses: string[] = []
    host.on('status', (s) => statuses.push(s))
    const trail: unknown[] = []
    createGameHandle<HitContract, 'host'>(host, 'hit').onStream('trail', (items, reset) => {
      if (reset) trail.length = 0
      trail.push(...items)
    })

    network.dropAll()
    expect(host.status).toBe('reconnecting')
    expect(bob.act('hit')).toBe(false)
    expect(host.view).not.toBeNull() // the last picture stays on screen while reconnecting

    clock.advance(700)
    expect(statuses).toEqual(['reconnecting', 'open'])
    expect([ann.status, bob.status]).toEqual(['open', 'open'])
    expect([ann.playerId, bob.playerId]).toEqual(['p1', 'p2'])
    ann.act('ink', { n: 2 })
    expect(host.stream('trail')).toEqual([1, 2])
    expect(trail).toEqual([1, 2])
    bob.act('hit')
    expect(host.view!.data).toMatchObject({ count: 1, names: ['Ann', 'Bob'] })
  })

  it('keeps retrying with backoff while the network is down', () => {
    boot()
    const host = open({ role: 'host' })
    network.offline = true
    network.dropAll()
    clock.advance(20_000)
    expect(host.status).toBe('reconnecting')
    const attempts = network.sockets.length - 1
    expect(attempts).toBeGreaterThanOrEqual(4)
    expect(attempts).toBeLessThanOrEqual(8)
    network.offline = false
    clock.advance(6_100)
    expect(host.status).toBe('open')
  })

  it('reconnects when the link goes silent without closing', () => {
    boot({ limits: { idleTimeoutMs: 10 * 60_000 } })
    const host = open({ role: 'host' })
    const code = host.code
    network.frozen = true
    clock.advance(24_000)
    expect(host.status).toBe('open')
    clock.advance(16_000)
    expect(host.status).toBe('reconnecting')
    network.frozen = false
    // Worst case: an attempt that stalled just before the link came back runs into its handshake timeout
    // (6 s), then the longest backoff (5 s plus jitter) passes before the attempt that succeeds.
    clock.advance(15_000)
    expect(host.status).toBe('open')
    expect(host.code).toBe(code)
  })

  it('gives up on a connection that opens but never answers, and keeps trying', () => {
    boot({ limits: { handshakeTimeoutMs: 10 * 60_000 } }) // the server will not close it for us
    network.frozen = true
    const host = connect({ url: 'ws://tv.test/ws', role: 'host', WebSocket: network.WebSocket, timers: clock, storage: memory() })
    opened.push(host)
    clock.advance(5_999)
    expect(host.status).toBe('connecting')
    expect(network.sockets).toHaveLength(1)
    clock.advance(1)
    expect(host.status).toBe('reconnecting')
    clock.advance(30_000)
    expect(network.sockets.length).toBeGreaterThanOrEqual(3)
    expect(host.status).toBe('reconnecting')
    network.frozen = false
    clock.advance(15_000)
    expect(host.status).toBe('open')
    expect(host.code).toMatch(/^[A-Z]{4}$/)
  })

  it('nudge() notices a dead link within seconds and reconnects at once when already waiting', () => {
    boot({ limits: { idleTimeoutMs: 10 * 60_000 } })
    const host = open({ role: 'host' })
    network.frozen = true
    host.nudge()
    clock.advance(3_000)
    expect(host.status).toBe('reconnecting')
    network.frozen = false
    host.nudge()
    clock.advance(0)
    expect(host.status).toBe('open')

    host.nudge() // healthy link: the ping is answered, nothing happens
    clock.advance(3_000)
    expect(host.status).toBe('open')
  })

  it('resumes the same room after a page reload, from stored tokens', () => {
    boot()
    const { host, ann, hostStorage, annStorage } = table()
    ann.act('hit')
    host.close()
    ann.close()
    expect(Object.keys(hostStorage.data)).toEqual(['tvgame:host'])

    const tv = open({ role: 'host', storage: hostStorage })
    expect(tv.code).toBe(host.code)
    expect(tv.view!.data).toMatchObject({ count: 1 })
    const phone = open({ role: 'player', code: host.code!, storage: annStorage })
    expect(phone.playerId).toBe('p1')
    expect(phone.view!.data).toEqual({ mine: 1 })
  })

  it('opens a new room when the stored host session is dead', () => {
    boot()
    const stale = memory({ 'tvgame:host': JSON.stringify({ code: 'BCDF', token: 'a'.repeat(32) }) })
    const host = open({ role: 'host', storage: stale })
    expect(host.status).toBe('open')
    expect(host.error).toBeNull()
    expect(JSON.parse(stale.data['tvgame:host']!).code).toBe(host.code)
  })

  it('rejoins by name when a stored player token is no longer valid', () => {
    boot()
    const host = open({ role: 'host' })
    const stale = memory({ 'tvgame:player': JSON.stringify({ code: host.code, token: 'b'.repeat(32) }) })
    const ann = open({ role: 'player', code: host.code!, name: 'Ann', storage: stale })
    expect(ann.status).toBe('open')
    expect(ann.playerId).toBe('p1')

    const nameless = open({ role: 'player', code: host.code!, storage: memory({ 'tvgame:player': JSON.stringify({ code: host.code, token: 'c'.repeat(32) }) }) })
    expect(nameless.status).toBe('closed')
    expect(nameless.error).toMatchObject({ code: 'BAD_TOKEN', fatal: true })
  })
})

describe('stopping', () => {
  it('stops for good on fatal handshake errors', () => {
    boot()
    const host = open({ role: 'host' })
    open({ role: 'player', code: host.code!, name: 'Ann' })
    const cases: [Partial<ConnectOptions>, string][] = [
      [{ code: 'ZZZZ', name: 'Cy' }, 'ROOM_NOT_FOUND'],
      [{ code: host.code!, name: 'ann' }, 'NAME_TAKEN'],
      [{ code: host.code!, name: '   ' }, 'NAME_INVALID'],
      [{ code: host.code! }, 'NAME_INVALID'],
    ]
    for (const [options, code] of cases) {
      const before = network.sockets.length
      const client = open({ role: 'player', ...options })
      expect(client.status, code).toBe('closed')
      expect(client.error, code).toMatchObject({ code, fatal: true })
      clock.advance(30_000)
      expect(network.sockets.length, `${code}: no reconnect`).toBe(before + 1)
    }
  })

  it('retries slowly when the server says to wait', () => {
    boot({ limits: { roomCreatesPerMinutePerAddress: 0 } })
    const errors: ClientError[] = []
    const host = connect({ url: 'ws://tv.test/ws', role: 'host', WebSocket: network.WebSocket, timers: clock, storage: memory() })
    opened.push(host)
    host.on('error', (error) => errors.push(error))
    clock.advance(0)
    expect(errors).toEqual([{ code: 'RATE_LIMITED', msg: 'Too many rooms created. Wait a minute.', fatal: false }])
    expect(host.status).toBe('reconnecting')
    clock.advance(9_999)
    expect(network.sockets).toHaveLength(1)
    clock.advance(1)
    expect(network.sockets).toHaveLength(2)
  })

  it('forgets the session and stops when kicked', () => {
    boot()
    const { ann, bob } = table()
    const storageOfBob = memory()
    bob.close()
    const bob2 = open({ role: 'player', code: ann.code!, name: 'Bob', storage: storageOfBob })
    expect(Object.keys(storageOfBob.data)).toEqual(['tvgame:player'])
    ann.lobby.kick(bob2.playerId!)
    expect(bob2.status).toBe('closed')
    expect(bob2.error).toMatchObject({ code: 'KICKED', fatal: true })
    expect(storageOfBob.data).toEqual({})
    const before = network.sockets.length
    clock.advance(30_000)
    expect(network.sockets.length).toBe(before)
  })

  it('close() keeps the stored session, leave() removes it', () => {
    boot()
    const storage = memory()
    const host = open({ role: 'host', storage })
    host.close()
    expect(host.status).toBe('closed')
    expect(storage.data['tvgame:host']).toBeDefined()
    expect(host.act('hit')).toBe(false)
    const again = open({ role: 'host', storage })
    again.leave()
    expect(storage.data).toEqual({})
    clock.advance(30_000)
    expect(again.status).toBe('closed')
  })
})

describe('clock', () => {
  it('estimates server time even when the device clock is wrong', () => {
    boot()
    const skewed: TimerApi = { now: () => clock.now() - 90_000, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout }
    const host = open({ role: 'host', timers: skewed })
    expect(Math.abs(host.serverNow() - clock.now())).toBeLessThanOrEqual(1)
    clock.advance(25_000)
    expect(Math.abs(host.serverNow() - clock.now())).toBeLessThanOrEqual(1)
  })
})

describe('link quality', () => {
  /** The test network, with every message from the server arriving `lag()` ms late. */
  function laggy(lag: () => number): ConnectOptions['WebSocket'] {
    const Real = network.WebSocket
    return function (this: unknown, url: string) {
      const ws = new Real(url)
      let handler: ((event: { data: unknown }) => void) | null = null
      Object.defineProperty(ws, 'onmessage', {
        get: () => (event: { data: unknown }) => void clock.setTimeout(() => handler?.(event), lag()),
        set(next: typeof handler) {
          handler = next
        },
      })
      return ws
    } as unknown as ConnectOptions['WebSocket']
  }

  it('is good on a quick link and says how long a round trip takes', () => {
    boot()
    const seen: string[] = []
    const host = open({ role: 'host', WebSocket: laggy(() => 12) })
    host.on('link', (quality) => seen.push(quality))
    clock.advance(100)
    expect(host.status).toBe('open')
    clock.advance(20_000)
    expect(host.link).toBe('good')
    expect(host.roundTripMs).toBe(12)
    expect(seen).toEqual([])
  })

  it('turns slow, then bad, as answers come late, and good again only once clearly better', () => {
    boot()
    let lag = 10
    const seen: string[] = []
    const host = open({ role: 'host', WebSocket: laggy(() => lag) })
    host.on('link', (quality) => seen.push(quality))
    clock.advance(20_000)
    expect(host.link).toBe('good')

    // One stray hiccup among quick answers is not a slow link.
    lag = 400
    clock.advance(2_000)
    lag = 10
    clock.advance(10_000)
    expect(seen).toEqual([])

    lag = LINK_SLOW_MS + 30
    clock.advance(6_000)
    expect(host.link).toBe('slow')
    lag = LINK_BAD_MS + 50
    clock.advance(6_000)
    expect(host.link).toBe('bad')
    // Just under the limit is not yet "better": it has to be clearly so.
    lag = LINK_SLOW_MS - 10
    clock.advance(30_000)
    expect(host.link).toBe('slow')
    lag = 20
    clock.advance(30_000)
    expect(host.link).toBe('good')
    expect(seen).toEqual(['slow', 'bad', 'slow', 'good'])
  })

  it('keeps a phone awake with steady pings only in a game, on a slow link, while the player plays', () => {
    boot()
    /** The test network with answers arriving `lag` ms late, counting the pings sent. */
    const wire = (count: { pings: number }, lag: number): ConnectOptions['WebSocket'] => {
      const Lagging = laggy(() => lag) as unknown as new (url: string) => { send(data: string): void }
      return function (this: unknown, url: string) {
        const ws = new Lagging(url)
        const send = ws.send.bind(ws)
        ws.send = (data: string) => {
          if (data.includes('"t":"ping"')) count.pings++
          send(data)
        }
        return ws
      } as unknown as ConnectOptions['WebSocket']
    }
    const counts = { tv: { pings: 0 }, ann: { pings: 0 }, bob: { pings: 0 } }
    const host = open({ role: 'host', WebSocket: wire(counts.tv, 80) })
    clock.advance(200)
    const ann = open({ role: 'player', code: host.code!, name: 'Ann', WebSocket: wire(counts.ann, 80) })
    const bob = open({ role: 'player', code: host.code!, name: 'Bob', WebSocket: wire(counts.bob, 5) })
    clock.advance(200)
    const during = (ms: number): number[] => {
      const before = [counts.tv.pings, counts.ann.pings, counts.bob.pings]
      clock.advance(ms)
      return [counts.tv.pings - before[0]!, counts.ann.pings - before[1]!, counts.bob.pings - before[2]!]
    }
    // Lobby: everybody measures every two seconds, slow link or not.
    expect(during(10_000)).toEqual([5, 5, 5])

    ann.lobby.start()
    clock.advance(200)
    expect(host.room!.phase).toBe('playing')
    // In a game the phones measure every second. Ann's slow link is noticed within a few of those.
    during(5_000)
    // Nobody has touched anything yet: no steady pings, even for Ann.
    expect(during(10_000)).toEqual([5, 10, 10])

    // Ann plays: her phone now pings ten times a second. Bob plays too, but his link is quick. The TV never does.
    ann.act('hit')
    bob.act('hit')
    const [tv, slow, quick] = during(10_000)
    expect(tv).toBe(5)
    expect(slow).toBeGreaterThanOrEqual(95)
    expect(slow).toBeLessThanOrEqual(101)
    expect(quick).toBe(10)
    // She puts the phone down: after a while it goes back to once a second...
    during(6_000)
    expect(during(10_000)).toEqual([5, 10, 10])
    // ...and is back at it with her next move.
    ann.act('hit')
    expect(during(5_000)[1]).toBeGreaterThanOrEqual(47)
    expect(ann.status).toBe('open')

    // Game over: back to the lobby rate, and the next game starts from scratch.
    ann.lobby.end()
    clock.advance(2_500)
    expect(during(10_000)).toEqual([5, 5, 5])
  })

  it('still reads the clock right with frequent pings', () => {
    boot()
    const host = open({ role: 'host' })
    clock.advance(60_000)
    expect(Math.abs(host.serverNow() - clock.now())).toBeLessThanOrEqual(1)
    expect(host.status).toBe('open')
  })
})

describe('storage', () => {
  it('survives a storage that throws', () => {
    boot()
    const broken: StorageLike = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
      removeItem: () => {
        throw new Error('denied')
      },
    }
    const host = open({ role: 'host', storage: broken })
    expect(host.status).toBe('open')
    host.leave()
  })
})
