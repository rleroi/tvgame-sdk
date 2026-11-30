import type { PlayerInfo, Role } from '@tvgame/protocol'
import type { RoomClient } from './client.ts'

/**
 * Shape of a game contract as the client sees it. Structurally identical to `GameContract`
 * in `@tvgame/game`; repeated here so view code never has to depend on the logic package.
 */
export interface ClientContract {
  hostView: unknown
  playerView: unknown
  actions: object
  events: object
  streams: object
}

type Keys<T> = keyof T & string
export type ViewOf<C extends ClientContract, R extends Role> = R extends 'host' ? C['hostView'] : C['playerView']
type PayloadArgs<P> = undefined extends P ? [payload?: P] : [payload: P]

/** What a game's view code gets to talk to its running game. Scoped to one game and one role. */
export interface GameHandle<C extends ClientContract, R extends Role = Role> {
  readonly role: R
  /** Game id. */
  readonly game: string
  /** Latest view, or undefined before the first one arrived. */
  view(): ViewOf<C, R> | undefined
  /** Calls the listener with the current view (if any) and on every change. Returns an unsubscribe function. */
  onView(listener: (view: ViewOf<C, R>) => void): () => void
  /** Transient events. Lossy: anything sent while this client was offline is gone. */
  onEvent<E extends Keys<C['events']>>(event: E, listener: (data: C['events'][E]) => void): () => void
  /**
   * Stream items. The listener is first called with everything received so far and `reset: true`,
   * then with each batch. On `reset: true` drop what you drew and start from the given items.
   */
  onStream<N extends Keys<C['streams']>>(name: N, listener: (items: readonly C['streams'][N][], reset: boolean) => void): () => void
  /** Sends an action. Players only; a no-op on the host. Returns false if not connected. */
  act<A extends Keys<C['actions']>>(action: A, ...payload: PayloadArgs<C['actions'][A]>): boolean
  players(): readonly PlayerInfo[]
  onPlayers(listener: (players: readonly PlayerInfo[]) => void): () => void
  /** This player, for controllers. */
  me(): PlayerInfo | null
  /** Server time in ms. Compare with `endsAt` values in views to draw countdowns. */
  serverNow(): number
}

/**
 * The client side of a game for one role. Framework-free on purpose: render into `element`
 * with anything (DOM, canvas, a UI library) and return a function that tears it down.
 */
export interface GameClient<C extends ClientContract, R extends Role> {
  mount(element: HTMLElement, game: GameHandle<C, R>): () => void
}

export type HostGame<C extends ClientContract> = GameClient<C, 'host'>
export type ControllerGame<C extends ClientContract> = GameClient<C, 'player'>

export interface DisposableGameHandle<C extends ClientContract, R extends Role> extends GameHandle<C, R> {
  /** Removes every subscription made through this handle. */
  dispose(): void
}

/** Builds the handle a shell passes to `GameClient.mount`. Shells call `dispose` when the game unmounts. */
export function createGameHandle<C extends ClientContract, R extends Role>(room: RoomClient, gameId: string): DisposableGameHandle<C, R> {
  let subscriptions: (() => void)[] = []
  const track = (unsubscribe: () => void): (() => void) => {
    subscriptions.push(unsubscribe)
    return () => {
      subscriptions = subscriptions.filter((s) => s !== unsubscribe)
      unsubscribe()
    }
  }
  const currentView = (): ViewOf<C, R> | undefined => {
    const view = room.view
    return view && view.game === gameId ? (view.data as ViewOf<C, R>) : undefined
  }

  return {
    role: room.role as R,
    game: gameId,
    view: currentView,
    onView(listener) {
      const unsubscribe = track(
        room.on('view', (view) => {
          if (view && view.game === gameId) listener(view.data as ViewOf<C, R>)
        }),
      )
      const current = currentView()
      if (current !== undefined) listener(current)
      return unsubscribe
    },
    onEvent(event, listener) {
      return track(
        room.on('event', (name, data, game) => {
          if (game === gameId && name === event) listener(data as never)
        }),
      )
    },
    onStream(name, listener) {
      const unsubscribe = track(
        room.on('stream', (stream, items, reset, game) => {
          if (game === gameId && stream === name) listener(items as never, reset)
        }),
      )
      listener((room.streamGame === gameId ? room.stream(name).slice() : []) as never, true)
      return unsubscribe
    },
    act: (action, ...payload) => room.role === 'player' && room.act(action, payload[0]),
    players: () => room.room?.players ?? [],
    onPlayers(listener) {
      const unsubscribe = track(room.on('room', (state) => listener(state.players)))
      if (room.room) listener(room.room.players)
      return unsubscribe
    },
    me: () => room.me,
    serverNow: () => room.serverNow(),
    dispose() {
      for (const unsubscribe of subscriptions) unsubscribe()
      subscriptions = []
    },
  }
}
