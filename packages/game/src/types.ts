import type { Validator } from './validate.ts'

/**
 * The typed surface a game shares between its logic (server) and its views (TV, phone).
 * Keep it in a types-only module so view code can import it without pulling in game logic.
 *
 * A contract is a plain type; it does not need to import anything from the SDK.
 */
export interface GameContract {
  /** What the TV gets. */
  hostView: unknown
  /** What one phone gets. Computed per player, so it may hold that player's secrets. */
  playerView: unknown
  /** Action name to payload type. */
  actions: object
  /** Transient event name to data type. Events are lossy. */
  events: object
  /** Stream name to item type. Streams are append-only logs the SDK keeps and replays. */
  streams: object
}

export type Keys<T> = keyof T & string

export interface Player {
  readonly id: string
  readonly name: string
  readonly connected: boolean
}

/** A group of clients. */
export type Audience = 'host' | 'players' | 'all'

/** Where an event goes: a group, or specific players. */
export type Target = Audience | { readonly player: string | readonly string[] }

/** One logical client of a session. All screens showing the host view count as one. */
export type ClientRef = { readonly role: 'host' } | { readonly role: 'player'; readonly id: string }

export interface StreamOptions {
  /** Who receives the stream. */
  to: Audience
  /** Maximum retained items. Appends beyond it are refused. Default 5000. */
  max?: number
}

/** Read-only context for view functions and setup. */
export interface ViewContext {
  /** Server time in ms. */
  readonly now: number
  /** Players taking part in this session, in join order. */
  readonly players: readonly Player[]
  /** Options the room passed when starting the game. */
  readonly options: Readonly<Record<string, unknown>>
}

export interface SetupContext extends ViewContext {
  /** Deterministic for a given session seed. Returns a float in [0, 1). */
  random(): number
  /** Integer in [0, maxExclusive). */
  randomInt(maxExclusive: number): number
  /** Returns a shuffled copy. */
  shuffle<T>(items: readonly T[]): T[]
}

/** Context for handlers that may cause effects. Effects apply only if the handler returns normally. */
export interface GameContext<C extends GameContract> extends SetupContext {
  /** Schedules the named timer handler. Setting a name again replaces the earlier schedule. */
  setTimer(name: string, delayMs: number): void
  clearTimer(name: string): void
  /** Sends a transient event. Default target is everyone. Not delivered to clients that are offline. */
  emit<E extends Keys<C['events']>>(event: E, data: C['events'][E], to?: Target): void
  /** Appends items to a stream. Returns false, appending nothing, if that would exceed the stream's max. */
  append<N extends Keys<C['streams']>>(stream: N, ...items: C['streams'][N][]): boolean
  /** Empties a stream; clients drop what they had. */
  resetStream(stream: Keys<C['streams']>): void
  streamLength(stream: Keys<C['streams']>): number
  /** Ends the session. The room returns to the lobby. */
  end(): void
}

export interface ActionContext<C extends GameContract> extends GameContext<C> {
  /** The player who sent the action. */
  readonly player: Player
}

export interface ActionDefinition<C extends GameContract, S, P> {
  /** Validates the untrusted payload from the phone. Whatever it returns is what `run` receives. */
  input: Validator<P>
  run(state: S, ctx: ActionContext<C>, payload: P): void
}

export interface GameDefinition<C extends GameContract, S> {
  /** Stable identifier, used on the wire. Lowercase letters, digits and dashes. */
  id: string
  /** Display name for the lobby. */
  name: string
  players: { min: number; max: number }
  /** Whether a player who joins the room mid-game is added to the running session. Default false. */
  lateJoin?: boolean

  /** Builds the initial state. Must return plain JSON data. */
  setup(ctx: SetupContext): S
  /** Runs once after setup; may set timers and emit. */
  start?(state: S, ctx: GameContext<C>): void

  actions: { [A in Keys<C['actions']>]: ActionDefinition<C, S, C['actions'][A]> }
  timers?: Record<string, (state: S, ctx: GameContext<C>) => void>
  streams?: { [N in Keys<C['streams']>]: StreamOptions }

  /** Only called when `lateJoin` is true. The player is already in `ctx.players`. */
  onPlayerJoin?(state: S, ctx: GameContext<C>, player: Player): void
  /** Called when a player is removed from the room. The player is no longer in `ctx.players`. */
  onPlayerLeave?(state: S, ctx: GameContext<C>, player: Player): void

  views: {
    host(state: S, ctx: ViewContext): C['hostView']
    player(state: S, ctx: ViewContext, player: Player): C['playerView']
  }
}

/** Any game, for registries that hold games of different contracts. */
export type AnyGame = GameDefinition<any, any>

/** Who should receive an output. */
export type Recipient = Audience | { readonly players: readonly string[] }

export type Output =
  /** A client's view changed. `json` is the serialised view. */
  | { kind: 'view'; to: ClientRef; json: string }
  | { kind: 'event'; to: Recipient; name: string; data: unknown }
  | { kind: 'stream'; to: Audience; name: string; reset: boolean; items: readonly unknown[] }
  /** The game called `ctx.end()`. */
  | { kind: 'end' }
  /** An action was ignored. For logging; nothing is sent to the client. */
  | { kind: 'reject'; player: string; action: string; reason: 'unknown-action' | 'invalid-payload' | 'not-playing' }
  /** A handler or view threw. State was rolled back to before the handler ran. */
  | { kind: 'fault'; where: string; error: unknown }

/** What one client needs when it (re)attaches: its current view and the full content of its streams. */
export type AttachOutput =
  | { kind: 'view'; json: string }
  | { kind: 'stream'; name: string; reset: true; items: readonly unknown[] }

export interface SessionOptions {
  now: number
  seed: number
  players: readonly Player[]
  options?: Record<string, unknown>
}

/** Everything needed to rebuild a session. Plain JSON. */
export interface SessionSnapshot {
  game: string
  state: unknown
  players: Player[]
  options: Record<string, unknown>
  timers: [name: string, dueAt: number][]
  streams: [name: string, items: unknown[]][]
  rng: number
  ended: boolean
}
