import { GameSession } from './session.ts'
import type { GameContract, GameDefinition, Keys, Output, Player, Recipient } from './types.ts'

export interface TestSessionOptions {
  /** Player names, or full player objects. Ids default to p1, p2, ... */
  players: readonly (string | Player)[]
  seed?: number
  now?: number
  options?: Record<string, unknown>
  /** Skip the automatic start(), to test setup alone. */
  autoStart?: boolean
}

export interface RecordedEvent {
  name: string
  data: unknown
  to: Recipient
}

export interface TestSession<C extends GameContract, S> {
  readonly session: GameSession<C, S>
  /** Fake clock, in ms. */
  readonly now: number
  readonly state: S
  readonly players: readonly Player[]
  readonly ended: boolean
  /** Every output produced so far, in order. */
  readonly outputs: readonly Output[]
  /** Events emitted so far. */
  readonly events: readonly RecordedEvent[]
  /** Handlers or views that threw. A passing test usually wants this empty. */
  readonly faults: readonly { where: string; error: unknown }[]
  /** Actions the session ignored. */
  readonly rejects: readonly { player: string; action: string; reason: string }[]

  start(): Output[]
  /** Sends an action as a player (id or name). The payload is validated like a real one. */
  act<A extends Keys<C['actions']>>(player: string, action: A, ...payload: undefined extends C['actions'][A] ? [C['actions'][A]?] : [C['actions'][A]]): Output[]
  /** Sends an arbitrary action and payload, for testing validation. */
  actRaw(player: string, action: string, payload?: unknown): Output[]
  /** Moves the clock forward, firing timers at their exact due times. */
  advance(ms: number): Output[]
  hostView(): C['hostView']
  playerView(player: string): C['playerView']
  stream<N extends Keys<C['streams']>>(name: N): C['streams'][N][]
  join(name: string): Player
  leave(player: string): Output[]
  setConnected(player: string, connected: boolean): Output[]
}

/** Runs a game in memory with a fake clock and a fixed seed. No server, no sockets. */
export function createTestSession<C extends GameContract, S>(
  game: GameDefinition<C, S>,
  options: TestSessionOptions,
): TestSession<C, S> {
  let now = options.now ?? 1_000_000
  let nextId = 1
  const initial: Player[] = options.players.map((p) =>
    typeof p === 'string' ? { id: `p${nextId++}`, name: p, connected: true } : p,
  )
  const session = GameSession.create(game, { now, seed: options.seed ?? 1, players: initial, options: options.options ?? {} })
  const outputs: Output[] = []

  const record = (produced: Output[]): Output[] => {
    outputs.push(...produced)
    return produced
  }
  const resolve = (player: string): string => {
    const found = session.currentPlayers.find((p) => p.id === player || p.name === player)
    return found ? found.id : player
  }

  const test: TestSession<C, S> = {
    session,
    get now() {
      return now
    },
    get state() {
      return session.peekState()
    },
    get players() {
      return session.currentPlayers
    },
    get ended() {
      return session.ended
    },
    outputs,
    get events() {
      return outputs.flatMap((o) => (o.kind === 'event' ? [{ name: o.name, data: o.data, to: o.to }] : []))
    },
    get faults() {
      return outputs.flatMap((o) => (o.kind === 'fault' ? [{ where: o.where, error: o.error }] : []))
    },
    get rejects() {
      return outputs.flatMap((o) => (o.kind === 'reject' ? [{ player: o.player, action: o.action, reason: o.reason }] : []))
    },
    start: () => record(session.start(now)),
    act: (player, action, ...payload) => record(session.act(now, resolve(player), action, payload[0])),
    actRaw: (player, action, payload) => record(session.act(now, resolve(player), action, payload)),
    advance(ms) {
      const target = now + ms
      const produced: Output[] = []
      for (;;) {
        const next = session.nextWakeAt()
        if (next === null || next > target) break
        now = Math.max(now, next)
        produced.push(...session.advance(now))
      }
      now = target
      return record(produced)
    },
    hostView: () => session.peekView(now, { role: 'host' }) as C['hostView'],
    playerView: (player) => session.peekView(now, { role: 'player', id: resolve(player) }) as C['playerView'],
    stream: (name) => [...session.peekStream(name)] as C['streams'][typeof name][],
    join(name) {
      const player: Player = { id: `p${nextId++}`, name, connected: true }
      record(session.playerJoined(now, player))
      return player
    },
    leave: (player) => record(session.playerLeft(now, resolve(player))),
    setConnected: (player, connected) => record(session.playerConnection(now, resolve(player), connected)),
  }
  if (options.autoStart !== false) test.start()
  return test
}
