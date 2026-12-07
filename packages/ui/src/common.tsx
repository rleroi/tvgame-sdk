import { createGameHandle } from '@tvgame/client'
import type { ClientContract, GameClient, GameHandle, RoomClient, ViewOf } from '@tvgame/client'
import type { PlayerInfo, Role } from '@tvgame/protocol'
import { render } from 'preact'
import type { ComponentType, JSX } from 'preact'
import { useEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks'
import { reportError } from './errors.ts'

/** A game client of any contract, as shells store them in their registries. */
// The contract is erased here on purpose: a registry holds games of different contracts.
export type AnyGameClient<R extends Role> = GameClient<never, R> | GameClient<ClientContract, R>

/** Creates a room client, re-renders the component whenever its state changes, and closes it on unmount. */
export function useRoomClient(create: () => RoomClient, deps: readonly unknown[]): RoomClient {
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const client = useMemo(create, deps)
  useEffect(() => {
    const off = [
      client.on('status', () => rerender(0)),
      client.on('welcome', () => rerender(0)),
      client.on('room', () => rerender(0)),
      client.on('error', () => rerender(0)),
      client.on('link', () => rerender(0)),
    ]
    rerender(0)
    return () => {
      for (const unsubscribe of off) unsubscribe()
      client.close()
    }
  }, [client])
  return client
}

export interface GameMountProps {
  client: RoomClient
  gameId: string
  game: AnyGameClient<Role>
}

/** Mounts a game's client side into a container and tears it down when the game or connection changes. */
export function GameMount({ client, gameId, game }: GameMountProps): JSX.Element {
  const container = useRef<HTMLDivElement>(null)
  const [failure, setFailure] = useState<string | null>(null)

  useEffect(() => {
    const element = container.current
    if (!element) return
    setFailure(null)
    const handle = createGameHandle<ClientContract, Role>(client, gameId)
    let unmount: (() => void) | undefined
    try {
      unmount = (game as GameClient<ClientContract, Role>).mount(element, handle)
    } catch (error) {
      reportError(error, `mount ${gameId}`)
      setFailure(String(error))
    }
    return () => {
      try {
        unmount?.()
      } catch (error) {
        reportError(error, `unmount ${gameId}`)
      }
      handle.dispose()
      while (element.firstChild) element.removeChild(element.firstChild)
    }
  }, [client, gameId, game])

  return (
    <div class="tvg-game-wrap">
      <div class="tvg-game" ref={container} />
      {failure !== null && <div class="tvg-notice">This game could not be shown. {failure}</div>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Preact adapter and hooks for game authors
// ---------------------------------------------------------------------------

export interface GameProps<C extends ClientContract, R extends Role> {
  game: GameHandle<C, R>
  view: ViewOf<C, R>
  players: readonly PlayerInfo[]
  /** This player (controllers only). */
  me: PlayerInfo | null
}

/** Latest view of the game; undefined until the first one arrives. */
export function useView<C extends ClientContract, R extends Role>(game: GameHandle<C, R>): ViewOf<C, R> | undefined {
  const [view, setView] = useState<ViewOf<C, R> | undefined>(() => game.view())
  // Wrapped in an updater so a view that happens to be a function is stored, not called.
  useEffect(() => game.onView((next) => setView(() => next)), [game])
  return view
}

export function usePlayers<C extends ClientContract, R extends Role>(game: GameHandle<C, R>): readonly PlayerInfo[] {
  const [players, setPlayers] = useState<readonly PlayerInfo[]>(() => game.players())
  useEffect(() => game.onPlayers((next) => setPlayers(() => next)), [game])
  return players
}

/** Whole seconds left until `endsAt` (server time, ms). Re-renders as it counts down. 0 when past or unset. */
export function useCountdown<C extends ClientContract, R extends Role>(game: GameHandle<C, R>, endsAt: number | null | undefined): number {
  const remaining = (): number => (endsAt ? Math.max(0, Math.ceil((endsAt - game.serverNow()) / 1000)) : 0)
  const [seconds, setSeconds] = useState(remaining)
  useEffect(() => {
    setSeconds(remaining())
    if (!endsAt) return
    const timer = setInterval(() => setSeconds(remaining()), 250)
    return () => clearInterval(timer)
  }, [game, endsAt])
  return seconds
}

function Bridge<C extends ClientContract, R extends Role>(props: { game: GameHandle<C, R>; component: ComponentType<GameProps<C, R>> }): JSX.Element | null {
  const view = useView(props.game)
  const players = usePlayers(props.game)
  if (view === undefined) return null
  const Component = props.component
  return <Component game={props.game} view={view} players={players} me={props.game.me()} />
}

/** Wraps a Preact component as a framework-free `GameClient`. */
export function preactGame<C extends ClientContract, R extends Role>(component: ComponentType<GameProps<C, R>>): GameClient<C, R> {
  return {
    mount(element, game) {
      render(<Bridge game={game} component={component} />, element)
      return () => render(null, element)
    },
  }
}

// ---------------------------------------------------------------------------
// Small shared pieces
// ---------------------------------------------------------------------------

/** QR code drawn as one SVG path. `rows` come from the server's welcome message. */
export function Qr({ rows, label }: { rows: readonly string[]; label: string }): JSX.Element | null {
  const size = rows.length
  if (size === 0) return null
  const quiet = 4
  let path = ''
  for (let y = 0; y < size; y++) {
    const row = rows[y]!
    for (let x = 0; x < size; x++) {
      if (row.charAt(x) !== '1') continue
      // Merge horizontal runs so the path stays short.
      let run = 1
      while (x + run < size && row.charAt(x + run) === '1') run++
      path += `M${x + quiet} ${y + quiet}h${run}v1h-${run}z`
      x += run - 1
    }
  }
  const total = size + quiet * 2
  return (
    <svg class="tvg-qr" viewBox={`0 0 ${total} ${total}`} role="img" aria-label={label} shape-rendering="crispEdges">
      <rect width={total} height={total} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  )
}

/** Derives the room server's WebSocket URL from the page address. */
export function defaultSocketUrl(): string {
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`
}

/** `https://play.example.com/j/BCDF` to `play.example.com/j`, for people who type instead of scanning. */
export function typedJoinAddress(joinUrl: string): string {
  return joinUrl.replace(/^[a-z]+:\/\//i, '').replace(/\/[^/]*$/, '')
}
