import { defineGame, v } from '@tvgame/game'
import { PROTOCOL_VERSION } from '@tvgame/protocol'
import type { ServerMessage } from '@tvgame/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { CLOSE, createRoomServer } from './index.ts'
import type { LogEntry, RoomServer, RoomServerOptions } from './index.ts'
import { connectTestSocket, createManualClock } from './testing.ts'
import type { ManualClock, TestSocket } from './testing.ts'

interface TapContract {
  hostView: { phase: string; total: number; names: string[]; online: number }
  playerView: { secret: string; taps: number }
  actions: { tap: undefined; draw: { n: number }; wipe: undefined; finish: undefined; crash: undefined }
  events: { ding: { by: string } }
  streams: { ink: number }
}
interface TapState {
  phase: 'early' | 'late'
  taps: Record<string, number>
}

function tapGame(id: string, lateJoin: boolean, min: number, max: number) {
  return defineGame<TapContract, TapState>({
    id,
    name: id.toUpperCase(),
    players: { min, max },
    lateJoin,
    setup: () => ({ phase: 'early', taps: {} }),
    start(_state, ctx) {
      ctx.setTimer('late', 5_000)
    },
    actions: {
      tap: {
        input: v.none(),
        run(state, ctx) {
          state.taps[ctx.player.id] = (state.taps[ctx.player.id] ?? 0) + 1
          ctx.emit('ding', { by: ctx.player.name }, 'host')
        },
      },
      draw: { input: v.object({ n: v.int(0, 999) }), run: (_state, ctx, p) => void ctx.append('ink', p.n) },
      wipe: { input: v.none(), run: (_state, ctx) => ctx.resetStream('ink') },
      finish: { input: v.none(), run: (_state, ctx) => ctx.end() },
      crash: {
        input: v.none(),
        run() {
          throw new Error('crash')
        },
      },
    },
    timers: {
      late(state) {
        state.phase = 'late'
      },
    },
    streams: { ink: { to: 'host', max: 1000 } },
    views: {
      host: (state, ctx) => ({
        phase: state.phase,
        total: Object.values(state.taps).reduce((a, b) => a + b, 0),
        names: ctx.players.map((p) => p.name),
        online: ctx.players.filter((p) => p.connected).length,
      }),
      player: (state, _ctx, player) => ({ secret: `secret-of-${player.id}`, taps: state.taps[player.id] ?? 0 }),
    },
  })
}

const duo = tapGame('duo', false, 2, 3)
const open = tapGame('open', true, 1, 8)

let server: RoomServer
let clock: ManualClock
let logs: LogEntry[]

function boot(options: Partial<RoomServerOptions> = {}): void {
  clock = createManualClock()
  logs = []
  server = createRoomServer({ games: [duo, open], clock, log: (entry) => logs.push(entry), ...options })
}

afterEach(() => server?.close())

function host(address?: string): { socket: TestSocket; code: string; token: string } {
  const socket = connectTestSocket(server, address ? { address } : {})
  socket.send({ t: 'create', v: PROTOCOL_VERSION })
  const welcome = socket.last('welcome')!
  return { socket, code: welcome.code, token: welcome.token }
}

function join(code: string, name: string, address?: string): { socket: TestSocket; id: string; token: string } {
  const socket = connectTestSocket(server, address ? { address } : {})
  socket.send({ t: 'join', v: PROTOCOL_VERSION, code, name })
  const welcome = socket.last('welcome')
  if (!welcome) throw new Error(`join failed: ${JSON.stringify(socket.last('err'))}`)
  return { socket, id: welcome.playerId!, token: welcome.token }
}

const types = (messages: ServerMessage[]): string[] => messages.map((m) => m.t)
const view = <T>(socket: TestSocket): T => socket.last('view')!.d as T
const errors = (socket: TestSocket): string[] => socket.received.flatMap((m) => (m.t === 'err' ? [m.code] : []))

/** Room with Ann (VIP) and Bob, game `duo` running. */
function playing(game = 'duo') {
  const h = host()
  const ann = join(h.code, 'Ann')
  const bob = join(h.code, 'Bob')
  ann.socket.send({ t: 'lobby', a: 'selectGame', game })
  ann.socket.send({ t: 'lobby', a: 'start' })
  return { h, ann, bob }
}

describe('rooms and lobby', () => {
  it('creates a room with a join URL and QR matrix', () => {
    boot()
    const socket = connectTestSocket(server, { origin: 'https://play.example' })
    socket.send({ t: 'create', v: PROTOCOL_VERSION })
    expect(types(socket.received)).toEqual(['welcome', 'room'])
    const welcome = socket.last('welcome')!
    expect(welcome.role).toBe('host')
    expect(welcome.code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}$/)
    expect(welcome.token).toMatch(/^[0-9a-f]{32}$/)
    expect(welcome.join.url).toBe(`https://play.example/j/${welcome.code}`)
    expect(welcome.join.qr.length).toBeGreaterThanOrEqual(21)
    expect(welcome.join.qr.every((row) => row.length === welcome.join.qr.length && /^[01]+$/.test(row))).toBe(true)
    expect(welcome.games.map((g) => g.id)).toEqual(['duo', 'open'])
    expect(socket.last('room')).toMatchObject({ phase: 'lobby', game: 'duo', players: [] })
    expect(server.stats()).toEqual({ rooms: 1, connections: 1, players: 0, playing: 0 })
  })

  it('lets players join by code, makes the first one VIP and cleans names', () => {
    boot()
    const h = host()
    const ann = join(` ${h.code.toLowerCase()} `, '  Ann\u0000​   Lee  ')
    const bob = join(h.code, 'Bob')
    expect(ann.id).toBe('p1')
    expect(h.socket.last('room')!.players).toEqual([
      { id: 'p1', name: 'Ann Lee', connected: true, vip: true, playing: true },
      { id: 'p2', name: 'Bob', connected: true, vip: false, playing: true },
    ])
    expect(bob.socket.last('room')!.players).toHaveLength(2)
  })

  it('refuses bad joins', () => {
    boot({ limits: { maxPlayersPerRoom: 2 } })
    const h = host()
    join(h.code, 'Ann')
    const attempt = (code: string, name: string): string => {
      const socket = connectTestSocket(server)
      socket.send({ t: 'join', v: PROTOCOL_VERSION, code, name })
      return errors(socket)[0] ?? 'ok'
    }
    expect(attempt('ZZZZ', 'Cy')).toBe('ROOM_NOT_FOUND')
    expect(attempt('nope!', 'Cy')).toBe('ROOM_NOT_FOUND')
    expect(attempt(h.code, ' \u0007 ')).toBe('NAME_INVALID')
    expect(attempt(h.code, 'ANN')).toBe('NAME_TAKEN')
    expect(attempt(h.code, 'Bob')).toBe('ok')
    expect(attempt(h.code, 'Cy')).toBe('ROOM_FULL')
  })

  it('rejects unsupported protocol versions and messages before a handshake', () => {
    boot()
    const socket = connectTestSocket(server)
    socket.send({ t: 'create', v: 99 })
    socket.send({ t: 'act', a: 'tap' })
    socket.send({ t: 'lobby', a: 'start' })
    expect(errors(socket)).toEqual(['BAD_VERSION', 'BAD_STATE', 'BAD_STATE'])
    expect(server.stats().rooms).toBe(0)
  })

  it('only lets the VIP or the host control the lobby', () => {
    boot()
    const h = host()
    const ann = join(h.code, 'Ann')
    const bob = join(h.code, 'Bob')
    bob.socket.send({ t: 'lobby', a: 'start' })
    expect(errors(bob.socket)).toEqual(['NOT_ALLOWED'])
    ann.socket.send({ t: 'lobby', a: 'selectGame', game: 'nope' })
    expect(errors(ann.socket)).toEqual(['UNKNOWN_GAME'])
    ann.socket.send({ t: 'lobby', a: 'selectGame', game: 'open' })
    expect(h.socket.last('room')!.game).toBe('open')
    h.socket.send({ t: 'lobby', a: 'selectGame', game: 'duo' })
    expect(bob.socket.last('room')!.game).toBe('duo')
  })

  it('checks the player count before starting', () => {
    boot()
    const h = host()
    const ann = join(h.code, 'Ann')
    ann.socket.send({ t: 'lobby', a: 'start' })
    expect(ann.socket.last('err')).toEqual({ t: 'err', code: 'PLAYER_COUNT', msg: 'DUO needs 2 to 3 players.' })
    expect(h.socket.last('room')!.phase).toBe('lobby')
  })

  it('answers pings in any state', () => {
    boot()
    const socket = connectTestSocket(server)
    socket.send({ t: 'ping', c: 42 })
    expect(socket.last('pong')).toEqual({ t: 'pong', c: 42, s: clock.now() })
  })
})

describe('playing', () => {
  it('sends each client its own view and keeps secrets apart', () => {
    boot()
    const { h, ann, bob } = playing()
    expect(h.socket.last('room')!.phase).toBe('playing')
    expect(view(h.socket)).toEqual({ phase: 'early', total: 0, names: ['Ann', 'Bob'], online: 2 })
    expect(view(ann.socket)).toEqual({ secret: 'secret-of-p1', taps: 0 })
    expect(view(bob.socket)).toEqual({ secret: 'secret-of-p2', taps: 0 })
    expect(JSON.stringify(ann.socket.received)).not.toContain('secret-of-p2')
    expect(JSON.stringify(h.socket.received)).not.toContain('secret-of')
    expect(h.socket.last('view')).toMatchObject({ g: 'duo', s: clock.now() })
  })

  it('applies actions, routes events, and ignores invalid or unknown ones', () => {
    boot()
    const { h, ann, bob } = playing()
    h.socket.take()
    bob.socket.take()
    ann.socket.send({ t: 'act', a: 'tap' })
    expect(types(h.socket.take())).toEqual(['evt', 'view'])
    expect(h.socket.last('evt')).toEqual({ t: 'evt', g: 'duo', e: 'ding', d: { by: 'Ann' } })
    expect(view(ann.socket)).toMatchObject({ taps: 1 })
    expect(bob.socket.take()).toEqual([])

    ann.socket.send({ t: 'act', a: 'draw', p: { n: 'x' } })
    ann.socket.send({ t: 'act', a: 'constructor' })
    ann.socket.send({ t: 'act', a: 'crash' })
    h.socket.send({ t: 'act', a: 'tap' })
    expect(h.socket.take()).toEqual([])
    expect(errors(ann.socket)).toEqual([])
    expect(logs.filter((l) => l.level === 'error').map((l) => l.msg)).toEqual(['game handler failed'])
  })

  it('fires game timers from the clock and returns to the lobby when the game ends', () => {
    boot()
    const { h, ann } = playing()
    clock.advance(4_999)
    expect(view(h.socket)).toMatchObject({ phase: 'early' })
    clock.advance(1)
    expect(view(h.socket)).toMatchObject({ phase: 'late' })

    ann.socket.send({ t: 'act', a: 'finish' })
    expect(h.socket.last('room')!.phase).toBe('lobby')
    expect(server.stats().playing).toBe(0)
    h.socket.take()
    ann.socket.send({ t: 'act', a: 'tap' })
    expect(h.socket.take()).toEqual([])
  })

  it('lets the VIP end the game from the lobby control', () => {
    boot()
    const { h, ann, bob } = playing()
    bob.socket.send({ t: 'lobby', a: 'end' })
    expect(h.socket.last('room')!.phase).toBe('playing')
    ann.socket.send({ t: 'lobby', a: 'end' })
    expect(h.socket.last('room')!.phase).toBe('lobby')
    clock.advance(60_000) // the cancelled game timer must not fire into a dead session
    expect(logs.filter((l) => l.level === 'error')).toEqual([])
  })

  it('keeps a mid-game joiner out when the game has no late join, and lets them in next round', () => {
    boot()
    const { h, ann } = playing('duo')
    const cy = join(h.code, 'Cy')
    expect(cy.socket.last('room')!.players[2]).toMatchObject({ name: 'Cy', playing: false })
    expect(cy.socket.last('view')).toBeUndefined()
    cy.socket.send({ t: 'act', a: 'tap' })
    expect(view(h.socket)).toMatchObject({ total: 0, names: ['Ann', 'Bob'] })
    ann.socket.send({ t: 'lobby', a: 'end' })
    expect(cy.socket.last('room')!.players[2]).toMatchObject({ playing: true })
  })

  it('adds a mid-game joiner to a game with late join', () => {
    boot()
    const { h } = playing('open')
    const cy = join(h.code, 'Cy')
    expect(view(cy.socket)).toEqual({ secret: 'secret-of-p3', taps: 0 })
    expect(view(h.socket)).toMatchObject({ names: ['Ann', 'Bob', 'Cy'] })
  })
})

describe('reconnecting', () => {
  it('marks a dropped player offline and resumes them with view and token', () => {
    boot()
    const { h, bob } = playing()
    bob.socket.close()
    expect(h.socket.last('room')!.players[1]).toMatchObject({ name: 'Bob', connected: false })
    expect(view(h.socket)).toMatchObject({ online: 1 })

    const again = connectTestSocket(server)
    again.send({ t: 'resume', v: PROTOCOL_VERSION, code: h.code, token: bob.token })
    expect(types(again.received)).toEqual(['welcome', 'room', 'view'])
    expect(again.last('welcome')).toMatchObject({ role: 'player', playerId: 'p2', token: bob.token })
    expect(view(again)).toEqual({ secret: 'secret-of-p2', taps: 0 })
    expect(view(h.socket)).toMatchObject({ online: 2 })
  })

  it('replays streams to a host that reloads, starting with a reset', () => {
    boot()
    const { h, ann } = playing()
    for (const n of [1, 2, 3]) ann.socket.send({ t: 'act', a: 'draw', p: { n } })
    expect(h.socket.received.filter((m) => m.t === 'stream')).toEqual([
      { t: 'stream', g: 'duo', n: 'ink', d: [1] },
      { t: 'stream', g: 'duo', n: 'ink', d: [2] },
      { t: 'stream', g: 'duo', n: 'ink', d: [3] },
    ])
    expect(ann.socket.received.some((m) => m.t === 'stream')).toBe(false)

    h.socket.close()
    const tv = connectTestSocket(server)
    tv.send({ t: 'resume', v: PROTOCOL_VERSION, code: h.code, token: h.token })
    expect(types(tv.received)).toEqual(['welcome', 'room', 'view', 'stream'])
    expect(tv.last('stream')).toEqual({ t: 'stream', g: 'duo', n: 'ink', r: 1, d: [1, 2, 3] })

    ann.socket.send({ t: 'act', a: 'wipe' })
    expect(tv.last('stream')).toEqual({ t: 'stream', g: 'duo', n: 'ink', r: 1, d: [] })
  })

  it('closes the older connection when a player resumes elsewhere', () => {
    boot()
    const { h, bob } = playing()
    const second = connectTestSocket(server)
    second.send({ t: 'resume', v: PROTOCOL_VERSION, code: h.code, token: bob.token })
    expect(bob.socket.closed?.code).toBe(CLOSE.REPLACED)
    expect(h.socket.last('room')!.players[1]).toMatchObject({ connected: true })
    second.send({ t: 'act', a: 'tap' })
    expect(view(second)).toMatchObject({ taps: 1 })
  })

  it('rejects wrong tokens and gives a free seat back to the same name', () => {
    boot()
    const { h, bob } = playing()
    const thief = connectTestSocket(server)
    thief.send({ t: 'resume', v: PROTOCOL_VERSION, code: h.code, token: 'f'.repeat(32) })
    expect(errors(thief)).toEqual(['BAD_TOKEN'])

    bob.socket.send({ t: 'act', a: 'tap' })
    bob.socket.close()
    const back = join(h.code, 'bob')
    expect(back.id).toBe('p2')
    expect(back.token).not.toBe(bob.token)
    expect(view(back.socket)).toEqual({ secret: 'secret-of-p2', taps: 1 })

    const stale = connectTestSocket(server)
    stale.send({ t: 'resume', v: PROTOCOL_VERSION, code: h.code, token: bob.token })
    expect(errors(stale)).toEqual(['BAD_TOKEN'])
  })

  it('hands VIP to another player when the VIP stays away', () => {
    boot({ limits: { vipHandoverMs: 20_000 } })
    const h = host()
    const ann = join(h.code, 'Ann')
    join(h.code, 'Bob')
    ann.socket.close()
    clock.advance(19_999)
    expect(h.socket.last('room')!.players.map((p) => p.vip)).toEqual([true, false])
    clock.advance(1)
    expect(h.socket.last('room')!.players.map((p) => p.vip)).toEqual([false, true])
  })
})

describe('kicking', () => {
  it('removes a player, tells them why, and updates the game', () => {
    boot()
    const { h, ann, bob } = playing('open')
    ann.socket.send({ t: 'lobby', a: 'kick', player: ann.id })
    expect(errors(ann.socket)).toEqual(['NOT_ALLOWED'])
    ann.socket.send({ t: 'lobby', a: 'kick', player: bob.id })
    expect(errors(bob.socket)).toEqual(['KICKED'])
    expect(bob.socket.closed?.code).toBe(CLOSE.KICKED)
    expect(h.socket.last('room')!.players.map((p) => p.name)).toEqual(['Ann'])
    expect(view(h.socket)).toMatchObject({ names: ['Ann'] })

    const back = connectTestSocket(server)
    back.send({ t: 'resume', v: PROTOCOL_VERSION, code: h.code, token: bob.token })
    expect(errors(back)).toEqual(['BAD_TOKEN'])
  })

  it('passes VIP on when the host removes the VIP', () => {
    boot()
    const h = host()
    const ann = join(h.code, 'Ann')
    join(h.code, 'Bob')
    h.socket.send({ t: 'lobby', a: 'kick', player: ann.id })
    expect(h.socket.last('room')!.players).toEqual([{ id: 'p2', name: 'Bob', connected: true, vip: true, playing: true }])
  })
})

describe('limits', () => {
  it('drops messages above the rate limit and says so once a second', () => {
    boot({ limits: { messagesPerSecond: 5, messageBurst: 10 } })
    const { h, ann } = playing('open')
    h.socket.take()
    for (let i = 0; i < 30; i++) ann.socket.send({ t: 'act', a: 'tap' })
    expect(errors(ann.socket)).toEqual(['RATE_LIMITED'])
    const applied = view<{ total: number }>(h.socket).total
    expect(applied).toBeGreaterThan(0)
    expect(applied).toBeLessThanOrEqual(10)
    clock.advance(1_000)
    ann.socket.send({ t: 'act', a: 'tap' })
    expect(view<{ total: number }>(h.socket).total).toBe(applied + 1)
  })

  it('closes a connection that keeps sending garbage', () => {
    boot({ limits: { maxBadMessages: 3 } })
    const socket = connectTestSocket(server)
    for (const junk of ['', '{', '[]', '{"t":"nope"}']) socket.send(junk)
    expect(errors(socket)).toEqual(['BAD_MESSAGE', 'BAD_MESSAGE', 'BAD_MESSAGE'])
    expect(socket.closed?.code).toBe(CLOSE.PROTOCOL_ERROR)
    expect(server.stats().connections).toBe(0)
  })

  it('blocks room-code guessing per address, for a minute', () => {
    boot({ limits: { joinFailuresPerMinutePerAddress: 3 } })
    const h = host('10.9.9.9')
    const guess = (code: string, address: string): string => {
      const socket = connectTestSocket(server, { address })
      socket.send({ t: 'join', v: PROTOCOL_VERSION, code, name: 'Eve' })
      return errors(socket)[0] ?? 'ok'
    }
    expect([guess('BBBB', '10.6.6.6'), guess('CCCC', '10.6.6.6'), guess('DDDD', '10.6.6.6')]).toEqual(Array(3).fill('ROOM_NOT_FOUND'))
    expect(guess(h.code, '10.6.6.6')).toBe('RATE_LIMITED')
    expect(guess(h.code, '10.7.7.7')).toBe('ok')
    clock.advance(60_000)
    expect(guess('FFFF', '10.6.6.6')).toBe('ROOM_NOT_FOUND')
  })

  it('limits room creation per address and in total', () => {
    boot({ limits: { roomCreatesPerMinutePerAddress: 2, maxRooms: 3 } })
    const create = (address: string): string => {
      const socket = connectTestSocket(server, { address })
      socket.send({ t: 'create', v: PROTOCOL_VERSION })
      return errors(socket)[0] ?? 'ok'
    }
    expect([create('10.1.1.1'), create('10.1.1.1'), create('10.1.1.1')]).toEqual(['ok', 'ok', 'RATE_LIMITED'])
    expect([create('10.2.2.2'), create('10.3.3.3')]).toEqual(['ok', 'SERVER_FULL'])
  })

  it('limits screens per room', () => {
    boot({ limits: { maxHostConnectionsPerRoom: 2 } })
    const h = host()
    const resume = (): string => {
      const socket = connectTestSocket(server)
      socket.send({ t: 'resume', v: PROTOCOL_VERSION, code: h.code, token: h.token })
      return errors(socket)[0] ?? 'ok'
    }
    expect([resume(), resume()]).toEqual(['ok', 'ROOM_FULL'])
  })
})

describe('housekeeping', () => {
  it('closes connections that never handshake or go silent', () => {
    boot({ limits: { handshakeTimeoutMs: 10_000, idleTimeoutMs: 30_000, sweepIntervalMs: 1_000 } })
    const lurker = connectTestSocket(server)
    const h = host()
    clock.advance(10_000)
    expect(lurker.closed?.code).toBe(CLOSE.HANDSHAKE_TIMEOUT)
    expect(h.socket.closed).toBeNull()
    clock.advance(15_000)
    h.socket.send({ t: 'ping', c: 1 })
    clock.advance(29_000)
    expect(h.socket.closed).toBeNull()
    clock.advance(2_000)
    expect(h.socket.closed?.code).toBe(CLOSE.IDLE)
  })

  it('deletes a room once it has been empty long enough', () => {
    boot({ limits: { emptyRoomTtlMs: 60_000, sweepIntervalMs: 1_000 } })
    const h = host()
    h.socket.close()
    clock.advance(59_000)
    expect(server.stats().rooms).toBe(1)
    clock.advance(2_000)
    expect(server.stats().rooms).toBe(0)
    const late = connectTestSocket(server)
    late.send({ t: 'resume', v: PROTOCOL_VERSION, code: h.code, token: h.token })
    expect(errors(late)).toEqual(['ROOM_NOT_FOUND'])
  })

  it('closes a room that reached its maximum age, telling everyone', () => {
    boot({ limits: { maxRoomAgeMs: 100_000, idleTimeoutMs: 1_000_000, sweepIntervalMs: 1_000 } })
    const { h, ann } = playing()
    clock.advance(100_000)
    expect(errors(h.socket)).toEqual(['ROOM_CLOSED'])
    expect(ann.socket.closed?.code).toBe(CLOSE.ROOM_CLOSED)
    expect(server.stats()).toEqual({ rooms: 0, connections: 0, players: 0, playing: 0 })
  })
})

describe('backpressure', () => {
  it('coalesces views, merges stream appends and drops events for a slow screen', () => {
    boot()
    const { h, ann } = playing('open')
    h.socket.take()
    h.socket.bufferedAmount = 10_000_000
    ann.socket.send({ t: 'act', a: 'tap' })
    ann.socket.send({ t: 'act', a: 'draw', p: { n: 1 } })
    ann.socket.send({ t: 'act', a: 'tap' })
    ann.socket.send({ t: 'act', a: 'draw', p: { n: 2 } })
    ann.socket.send({ t: 'act', a: 'draw', p: { n: 3 } })
    ann.socket.send({ t: 'act', a: 'tap' })
    clock.advance(200)
    expect(h.socket.take()).toEqual([])

    h.socket.bufferedAmount = 0
    clock.advance(50)
    const flushed = h.socket.take()
    expect(types(flushed)).toEqual(['stream', 'stream', 'view'])
    expect(flushed[0]).toMatchObject({ n: 'ink', d: [1] })
    expect(flushed[1]).toMatchObject({ n: 'ink', d: [2, 3] })
    expect(flushed[2]).toMatchObject({ d: { total: 3 } })
  })

  it('drops queued appends when the stream is reset', () => {
    boot()
    const { h, ann } = playing('open')
    h.socket.take()
    h.socket.bufferedAmount = 10_000_000
    ann.socket.send({ t: 'act', a: 'draw', p: { n: 1 } })
    ann.socket.send({ t: 'act', a: 'draw', p: { n: 2 } })
    ann.socket.send({ t: 'act', a: 'wipe' })
    ann.socket.send({ t: 'act', a: 'draw', p: { n: 9 } })
    h.socket.bufferedAmount = 0
    clock.advance(50)
    // The reset and the append after it travel as one frame: drop everything, then these items.
    expect(h.socket.take()).toEqual([{ t: 'stream', g: 'open', n: 'ink', r: 1, d: [9] }])
  })

  it('closes a connection whose backlog keeps growing', () => {
    boot({ limits: { maxQueuedFrames: 5, messagesPerSecond: 1000, messageBurst: 1000 } })
    const { h, ann } = playing('open')
    h.socket.bufferedAmount = 10_000_000
    // Alternate appends with resets of nothing: each wipe+draw pair cannot merge with the previous frame.
    for (let i = 0; i < 20 && !h.socket.closed; i++) {
      ann.socket.send({ t: 'act', a: 'draw', p: { n: i } })
      ann.socket.send({ t: 'lobby', a: 'selectGame', game: 'nope' })
      ann.socket.send({ t: 'ping', c: i })
      h.socket.send({ t: 'ping', c: i })
    }
    expect(h.socket.closed?.code).toBe(CLOSE.SLOW_CONSUMER)
    expect(ann.socket.closed).toBeNull()
  })
})

describe('configuration', () => {
  it('refuses duplicate or missing games', () => {
    expect(() => createRoomServer({ games: [] })).toThrow(/at least one game/)
    expect(() => createRoomServer({ games: [duo, duo] })).toThrow(/duplicate game id/)
  })

  it('uses custom join URLs and can skip the QR code', () => {
    boot({ joinUrl: (code) => `tvgame://join/${code}`, qr: null })
    const h = host()
    expect(h.socket.last('welcome')!.join).toEqual({ url: `tvgame://join/${h.code}`, qr: [] })
  })

  it('closes every connection on shutdown and refuses new ones', () => {
    boot()
    const { h, ann } = playing()
    server.close()
    expect(h.socket.closed?.code).toBe(CLOSE.SERVER_SHUTDOWN)
    expect(ann.socket.closed?.code).toBe(CLOSE.SERVER_SHUTDOWN)
    expect(connectTestSocket(server).closed?.code).toBe(CLOSE.SERVER_SHUTDOWN)
    expect(clock.pending).toBe(0)
  })
})
