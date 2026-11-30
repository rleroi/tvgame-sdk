import type {
  ActionContext,
  ActionDefinition,
  AttachOutput,
  Audience,
  ClientRef,
  GameContext,
  GameContract,
  GameDefinition,
  Output,
  Player,
  Recipient,
  SessionOptions,
  SessionSnapshot,
  SetupContext,
  StreamOptions,
  Target,
  ViewContext,
} from './types.ts'
import { clone } from './clone.ts'
import { invalid } from './validate.ts'

const DEFAULT_STREAM_MAX = 5000
/** Upper bound on timers fired by one advance() call; stops a zero-delay timer loop from hanging the server. */
const MAX_TIMERS_PER_ADVANCE = 1000

type Effect =
  | { kind: 'setTimer'; name: string; at: number }
  | { kind: 'clearTimer'; name: string }
  | { kind: 'emit'; name: string; data: unknown; to: Recipient }
  | { kind: 'append'; name: string; items: unknown[] }
  | { kind: 'reset'; name: string }
  | { kind: 'end' }

/** Own-property lookup. Names come from the network, so `constructor` or `__proto__` must not resolve. */
function own<T>(record: object | undefined, key: string): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? (record as Record<string, T>)[key] : undefined
}

function toRecipient(target: Target | undefined): Recipient {
  if (target === undefined) return 'all'
  if (typeof target === 'string') return target
  return { players: typeof target.player === 'string' ? [target.player] : [...target.player] }
}

function audienceIncludes(audience: Audience, client: ClientRef): boolean {
  return audience === 'all' || (audience === 'host' ? client.role === 'host' : client.role === 'player')
}

function viewKey(client: ClientRef): string {
  return client.role === 'host' ? 'h' : `p:${client.id}`
}

interface SessionFields<S> {
  state: S
  players: Player[]
  options: Record<string, unknown>
  rng: number
  timers: Iterable<[string, number]>
  streams: Iterable<[string, unknown[]]>
  ended: boolean
  started: boolean
}

/**
 * One running game. Pure: no IO, no real clock, no real timers.
 *
 * Every input method takes the current time and returns the outputs it caused. The caller
 * (the room server, or a test) delivers outputs and calls `advance` when `nextWakeAt` is due.
 */
export class GameSession<C extends GameContract, S> {
  readonly game: GameDefinition<C, S>
  private state: S
  private players: Player[]
  private readonly options: Record<string, unknown>
  private readonly timers: Map<string, number>
  private readonly streams: Map<string, unknown[]>
  private readonly lastViews = new Map<string, string>()
  private rng: number
  private isEnded: boolean
  private started: boolean

  private constructor(game: GameDefinition<C, S>, fields: SessionFields<S>) {
    this.game = game
    this.state = fields.state
    this.players = fields.players
    this.options = fields.options
    this.rng = fields.rng
    this.timers = new Map(fields.timers)
    this.streams = new Map(fields.streams)
    this.isEnded = fields.ended
    this.started = fields.started
  }

  /** Creates a session and runs the game's `setup`. Call `start` next. */
  static create<C extends GameContract, S>(game: GameDefinition<C, S>, options: SessionOptions): GameSession<C, S> {
    const session = new GameSession<C, S>(game, {
      state: undefined as S,
      players: options.players.map((p) => ({ id: p.id, name: p.name, connected: p.connected })),
      options: { ...options.options },
      rng: options.seed | 0,
      timers: [],
      streams: [],
      ended: false,
      started: false,
    })
    session.state = game.setup(session.setupContext(options.now))
    return session
  }

  /** Rebuilds a session from `snapshot()`. Views are sent again on the next change or attach. */
  static restore<C extends GameContract, S>(game: GameDefinition<C, S>, snapshot: SessionSnapshot): GameSession<C, S> {
    if (snapshot.game !== game.id) throw new Error(`snapshot is for game "${snapshot.game}", not "${game.id}"`)
    return new GameSession<C, S>(game, {
      state: clone(snapshot.state) as S,
      players: snapshot.players.map((p) => ({ ...p })),
      options: { ...snapshot.options },
      rng: snapshot.rng,
      timers: snapshot.timers,
      streams: snapshot.streams.map(([name, items]): [string, unknown[]] => [name, [...items]]),
      ended: snapshot.ended,
      started: true,
    })
  }

  snapshot(): SessionSnapshot {
    return {
      game: this.game.id,
      state: clone(this.state),
      players: this.players.map((p) => ({ ...p })),
      options: { ...this.options },
      timers: [...this.timers],
      streams: [...this.streams].map(([name, items]): [string, unknown[]] => [name, [...items]]),
      rng: this.rng,
      ended: this.isEnded,
    }
  }

  get ended(): boolean {
    return this.isEnded
  }

  /** Current players of the session, in join order. */
  get currentPlayers(): readonly Player[] {
    return this.players
  }

  /** Read access to state, for tests and debugging. Do not mutate. */
  peekState(): S {
    return this.state
  }

  /** Computes a client's view without touching change tracking. For tests and debugging. */
  peekView(now: number, client: ClientRef): unknown {
    return this.computeView(this.viewContext(now), client)
  }

  /** Current content of a stream. For tests and debugging. */
  peekStream(name: string): readonly unknown[] {
    return this.streams.get(name) ?? []
  }

  hasPlayer(playerId: string): boolean {
    return this.players.some((p) => p.id === playerId)
  }

  // -------------------------------------------------------------------------
  // Inputs
  // -------------------------------------------------------------------------

  /** Runs the game's `start` hook and produces everyone's first view. */
  start(now: number): Output[] {
    if (this.started) return []
    this.started = true
    return this.run(now, 'start', (ctx) => this.game.start?.(this.state, ctx))
  }

  /** Applies an action sent by a player. `raw` is the untrusted payload. */
  act(now: number, playerId: string, action: string, raw: unknown): Output[] {
    if (this.isEnded) return []
    const player = this.players.find((p) => p.id === playerId)
    if (!player) return [{ kind: 'reject', player: playerId, action, reason: 'not-playing' }]
    const definition = own<ActionDefinition<C, S, unknown>>(this.game.actions, action)
    if (!definition) return [{ kind: 'reject', player: playerId, action, reason: 'unknown-action' }]
    let payload: unknown
    try {
      payload = definition.input(raw)
    } catch {
      payload = invalid
    }
    if (payload === invalid) return [{ kind: 'reject', player: playerId, action, reason: 'invalid-payload' }]
    return this.run(
      now,
      `action:${action}`,
      (ctx) => definition.run(this.state, ctx as ActionContext<C>, payload),
      player,
    )
  }

  /** Time at which `advance` must be called next, or null if no timer is pending. */
  nextWakeAt(): number | null {
    let next: number | null = null
    for (const at of this.timers.values()) if (next === null || at < next) next = at
    return next
  }

  /** Fires every timer due at `now`, earliest first. */
  advance(now: number): Output[] {
    const outputs: Output[] = []
    for (let fired = 0; !this.isEnded; fired++) {
      let dueName: string | null = null
      let dueAt = Infinity
      for (const [name, at] of this.timers) {
        if (at <= now && at < dueAt) {
          dueName = name
          dueAt = at
        }
      }
      if (dueName === null) break
      if (fired >= MAX_TIMERS_PER_ADVANCE) {
        outputs.push({ kind: 'fault', where: `timer:${dueName}`, error: new Error('timer loop: too many timers fired at once') })
        this.timers.delete(dueName)
        break
      }
      this.timers.delete(dueName)
      const handler = own<(state: S, ctx: GameContext<C>) => void>(this.game.timers, dueName)
      if (!handler) {
        outputs.push({ kind: 'fault', where: `timer:${dueName}`, error: new Error(`no handler for timer "${dueName}"`) })
        continue
      }
      outputs.push(...this.run(now, `timer:${dueName}`, (ctx) => handler(this.state, ctx)))
    }
    return outputs
  }

  /** Adds a player who joined the room mid-game. Only meaningful when the game allows late joins. */
  playerJoined(now: number, player: Player): Output[] {
    if (this.isEnded || this.hasPlayer(player.id)) return []
    const added: Player = { id: player.id, name: player.name, connected: player.connected }
    this.players = [...this.players, added]
    return this.run(now, 'onPlayerJoin', (ctx) => this.game.onPlayerJoin?.(this.state, ctx, added))
  }

  /** Removes a player who left the room for good (kicked). A dropped connection is not a leave. */
  playerLeft(now: number, playerId: string): Output[] {
    const player = this.players.find((p) => p.id === playerId)
    if (this.isEnded || !player) return []
    this.players = this.players.filter((p) => p.id !== playerId)
    this.lastViews.delete(viewKey({ role: 'player', id: playerId }))
    return this.run(now, 'onPlayerLeave', (ctx) => this.game.onPlayerLeave?.(this.state, ctx, player))
  }

  /** Records that a player's connection came or went, and refreshes views that show it. */
  playerConnection(now: number, playerId: string, connected: boolean): Output[] {
    if (this.isEnded) return []
    const index = this.players.findIndex((p) => p.id === playerId)
    const player = this.players[index]
    if (!player || player.connected === connected) return []
    this.players = this.players.map((p, i) => (i === index ? { ...p, connected } : p))
    const outputs: Output[] = []
    this.refreshViews(now, outputs)
    return outputs
  }

  /**
   * What a client needs when it (re)connects: its current view, then the full content of each
   * stream it is in the audience of. Deliver these only to the connection that attached.
   */
  attach(now: number, client: ClientRef): AttachOutput[] {
    if (this.isEnded || !this.started) return []
    if (client.role === 'player' && !this.hasPlayer(client.id)) return []
    const outputs: AttachOutput[] = []
    try {
      const json = JSON.stringify(this.computeView(this.viewContext(now), client)) ?? 'null'
      this.lastViews.set(viewKey(client), json)
      outputs.push({ kind: 'view', json })
    } catch {
      const last = this.lastViews.get(viewKey(client))
      if (last !== undefined) outputs.push({ kind: 'view', json: last })
    }
    for (const [name, items] of this.streams) {
      const declared = own<StreamOptions>(this.game.streams, name)
      if (declared && audienceIncludes(declared.to, client)) {
        outputs.push({ kind: 'stream', name, reset: true, items: [...items] })
      }
    }
    return outputs
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private nextRandom(): number {
    // mulberry32: tiny, fast, and its whole state is one int, so it snapshots trivially.
    this.rng = (this.rng + 0x6d2b79f5) | 0
    let t = Math.imul(this.rng ^ (this.rng >>> 15), 1 | this.rng)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  private viewContext(now: number): ViewContext {
    return { now, players: this.players, options: this.options }
  }

  private setupContext(now: number): SetupContext {
    const random = (): number => this.nextRandom()
    return {
      now,
      players: this.players,
      options: this.options,
      random,
      randomInt: (maxExclusive) => Math.floor(random() * Math.max(0, Math.floor(maxExclusive))),
      shuffle: (items) => {
        const out = [...items]
        for (let i = out.length - 1; i > 0; i--) {
          const j = Math.floor(random() * (i + 1))
          const tmp = out[i]!
          out[i] = out[j]!
          out[j] = tmp
        }
        return out
      },
    }
  }

  private pendingLength(name: string, effects: readonly Effect[]): number {
    let length = this.streams.get(name)?.length ?? 0
    for (const effect of effects) {
      if (effect.kind === 'reset' && effect.name === name) length = 0
      else if (effect.kind === 'append' && effect.name === name) length += effect.items.length
    }
    return length
  }

  private streamOptions(name: string): StreamOptions {
    const declared = own<StreamOptions>(this.game.streams, name)
    if (!declared) throw new Error(`stream "${name}" is not declared in game "${this.game.id}"`)
    return declared
  }

  private context(now: number, effects: Effect[], player: Player | undefined): GameContext<C> & { player?: Player } {
    const context: GameContext<C> & { player?: Player } = {
      ...this.setupContext(now),
      setTimer: (name, delayMs) => {
        if (!own(this.game.timers, name)) throw new Error(`no handler for timer "${name}" in game "${this.game.id}"`)
        if (!Number.isFinite(delayMs)) throw new Error(`timer "${name}": delay must be a finite number`)
        effects.push({ kind: 'setTimer', name, at: now + Math.max(0, delayMs) })
      },
      clearTimer: (name) => {
        effects.push({ kind: 'clearTimer', name })
      },
      emit: (event, data, to) => {
        effects.push({ kind: 'emit', name: event, data, to: toRecipient(to) })
      },
      append: (stream, ...items) => {
        const max = this.streamOptions(stream).max ?? DEFAULT_STREAM_MAX
        if (this.pendingLength(stream, effects) + items.length > max) return false
        if (items.length > 0) effects.push({ kind: 'append', name: stream, items })
        return true
      },
      resetStream: (stream) => {
        this.streamOptions(stream)
        effects.push({ kind: 'reset', name: stream })
      },
      streamLength: (stream) => this.pendingLength(stream, effects),
      end: () => {
        effects.push({ kind: 'end' })
      },
    }
    if (player) context.player = player
    return context
  }

  /** Runs a handler. Its effects are applied only if it returns normally; otherwise state is restored. */
  private run(now: number, where: string, handler: (ctx: GameContext<C>) => void, player?: Player): Output[] {
    if (this.isEnded) return []
    let backup: S
    try {
      backup = clone(this.state)
    } catch (error) {
      return [{ kind: 'fault', where, error: new Error(`game state is not plain data: ${String(error)}`) }]
    }
    const rngBackup = this.rng
    const effects: Effect[] = []
    try {
      handler(this.context(now, effects, player))
    } catch (error) {
      this.state = backup
      this.rng = rngBackup
      return [{ kind: 'fault', where, error }]
    }
    const outputs = this.commit(effects)
    if (!this.isEnded) this.refreshViews(now, outputs)
    return outputs
  }

  private commit(effects: readonly Effect[]): Output[] {
    const outputs: Output[] = []
    for (const effect of effects) {
      switch (effect.kind) {
        case 'setTimer':
          // Delete first so the map keeps scheduling order, which breaks ties between equal due times.
          this.timers.delete(effect.name)
          this.timers.set(effect.name, effect.at)
          break
        case 'clearTimer':
          this.timers.delete(effect.name)
          break
        case 'emit':
          outputs.push({ kind: 'event', to: effect.to, name: effect.name, data: effect.data })
          break
        case 'append': {
          const log = this.streams.get(effect.name)
          if (log) log.push(...effect.items)
          else this.streams.set(effect.name, [...effect.items])
          outputs.push({ kind: 'stream', to: this.streamOptions(effect.name).to, name: effect.name, reset: false, items: effect.items })
          break
        }
        case 'reset':
          this.streams.set(effect.name, [])
          outputs.push({ kind: 'stream', to: this.streamOptions(effect.name).to, name: effect.name, reset: true, items: [] })
          break
        case 'end':
          this.isEnded = true
          this.timers.clear()
          outputs.push({ kind: 'end' })
          return outputs
      }
    }
    return outputs
  }

  private computeView(ctx: ViewContext, client: ClientRef): unknown {
    if (client.role === 'host') return this.game.views.host(this.state, ctx)
    const player = this.players.find((p) => p.id === client.id)
    if (!player) throw new Error(`player "${client.id}" is not in this session`)
    return this.game.views.player(this.state, ctx, player)
  }

  /** Recomputes every view and reports the ones whose serialised form changed. */
  private refreshViews(now: number, outputs: Output[]): void {
    const ctx = this.viewContext(now)
    const clients: ClientRef[] = [{ role: 'host' }, ...this.players.map((p): ClientRef => ({ role: 'player', id: p.id }))]
    for (const client of clients) {
      let json: string
      try {
        json = JSON.stringify(this.computeView(ctx, client)) ?? 'null'
      } catch (error) {
        outputs.push({ kind: 'fault', where: `view:${client.role}`, error })
        continue
      }
      const key = viewKey(client)
      if (this.lastViews.get(key) === json) continue
      this.lastViews.set(key, json)
      outputs.push({ kind: 'view', to: client, json })
    }
  }
}
