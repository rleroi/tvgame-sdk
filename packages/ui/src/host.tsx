import { connect } from '@tvgame/client'
import type { RoomClient, RoomState } from '@tvgame/client'
import type { GameInfo, JoinInfo, PlayerInfo } from '@tvgame/protocol'
import type { ComponentType, JSX } from 'preact'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { defaultSocketUrl, GameMount, Qr, typedJoinAddress, useRoomClient } from './common.tsx'
import type { AnyGameClient } from './common.tsx'
import { onErrorsChanged, recentErrors } from './errors.ts'
import { browserPlatform } from './platform.ts'
import type { Platform } from './platform.ts'

export interface HostShellProps {
  /** Host-side game clients by game id. */
  games: Record<string, AnyGameClient<'host'>>
  /** WebSocket URL of the room server. Default: `/ws` on the page's own host. */
  url?: string
  platform?: Platform
  /** Shown at the top of the lobby. */
  title?: string
  /** Shows a panel with device and connection details. */
  debug?: boolean
  /**
   * Replaces the built-in lobby screen. The shell still owns the connection, the room and the
   * running game; this component only draws the screen people see while they join.
   */
  lobby?: ComponentType<HostLobbyProps>
}

/** What a custom lobby is given. It is rendered again whenever any of it changes. */
export interface HostLobbyProps {
  room: RoomState
  /** Address and QR code that phones join with. */
  join: JoinInfo
  /** Every game the server offers. `room.game` is the id of the one selected. */
  games: readonly GameInfo[]
  /** One line saying what the room is waiting for, for example "Ann starts Quiz from the phone". */
  hint: string
  /**
   * Room control from the TV itself, for a remote, keyboard or mouse. The first player's phone can do
   * the same; whichever acts last wins. The server refuses a start with too few or too many players.
   */
  actions: {
    selectGame(id: string): void
    start(): void
  }
}

const RELOAD_FLAG = 'tvgame:reloaded-for-version'

/** Reloads to pick up a newer build, but only once, so a server that is truly incompatible cannot cause a reload loop. */
function reloadOnce(): boolean {
  try {
    if (sessionStorage.getItem(RELOAD_FLAG)) return false
    sessionStorage.setItem(RELOAD_FLAG, '1')
  } catch {
    return false
  }
  location.reload()
  return true
}

/**
 * The TV side of a room: opens it, shows the lobby with the QR code, and mounts the running game.
 * Needs no remote control input; everything is driven from the first player's phone.
 */
export function HostShell(props: HostShellProps): JSX.Element {
  const platform = useMemo(() => props.platform ?? browserPlatform(), [props.platform])
  const [generation, setGeneration] = useState(0)
  const [stopped, setStopped] = useState<string | null>(null)
  const client = useRoomClient(
    () => connect({ url: props.url ?? defaultSocketUrl(), role: 'host', storage: platform.storage }),
    [generation, props.url, platform],
  )

  useEffect(() => {
    platform.keepAwake(true)
    return () => platform.keepAwake(false)
  }, [platform])

  useEffect(
    () =>
      client.on('error', (error) => {
        if (!error.fatal) return
        if (error.code === 'BAD_VERSION' && reloadOnce()) return
        // The room is gone (closed, expired). Say so briefly, then open a new one.
        setStopped(error.msg)
        setTimeout(() => {
          setStopped(null)
          setGeneration((n) => n + 1)
        }, 4000)
      }),
    [client],
  )

  const room = client.room
  const game = room && room.phase === 'playing' && room.game ? props.games[room.game] : undefined

  return (
    <div class="tvg-host">
      <div class="tvg-safe">
        {stopped !== null ? (
          <Splash text={stopped} />
        ) : !room || !client.join ? (
          <Splash text="Connecting" />
        ) : room.phase === 'lobby' ? (
          props.lobby ? (
            <props.lobby
              room={room}
              join={client.join}
              games={client.games}
              hint={lobbyHint(room.players, selectedGame(client))}
              actions={{ selectGame: (id) => void client.lobby.selectGame(id), start: () => void client.lobby.start() }}
            />
          ) : (
            <Lobby client={client} title={props.title ?? 'Game night'} />
          )
        ) : game && room.game ? (
          <GameMount client={client} gameId={room.game} game={game} />
        ) : (
          <Splash text="This screen cannot show the selected game. Reload it to update." />
        )}
      </div>
      {room && room.phase === 'playing' && client.join && (
        <div class="tvg-badge">
          {typedJoinAddress(client.join.url)} <b>{room.code}</b>
        </div>
      )}
      {client.status === 'reconnecting' && room && <div class="tvg-banner">Reconnecting</div>}
      {client.link !== 'good' && client.status === 'open' && room && room.phase === 'playing' && (
        // The TV's own link to the server is slow: everything on screen lags, for every player.
        <div class={`tvg-signal tvg-signal-${client.link}`} data-testid="weak-signal">
          Slow connection on this screen
        </div>
      )}
      {props.debug && <DebugPanel client={client} platform={platform} />}
    </div>
  )
}

function Splash({ text }: { text: string }): JSX.Element {
  return (
    <div class="tvg-splash">
      <div class="tvg-splash-text">{text}</div>
    </div>
  )
}

function selectedGame(client: RoomClient): GameInfo | undefined {
  const id = client.room?.game
  return client.games.filter((game) => game.id === id)[0]
}

function lobbyHint(players: readonly PlayerInfo[], game: GameInfo | undefined): string {
  if (players.length === 0) return 'Waiting for the first player'
  if (!game) return 'Pick a game on the phone'
  const vip = players.filter((p) => p.vip)[0]
  if (players.length < game.minPlayers) {
    const missing = game.minPlayers - players.length
    return `${game.name} needs ${missing} more ${missing === 1 ? 'player' : 'players'}`
  }
  if (players.length > game.maxPlayers) return `${game.name} takes at most ${game.maxPlayers} players`
  return `${vip ? vip.name : 'The first player'} starts ${game.name} from the phone`
}

function Lobby({ client, title }: { client: RoomClient; title: string }): JSX.Element {
  const room = client.room!
  const join = client.join!
  const game = client.games.filter((g) => g.id === room.game)[0]
  return (
    <div class="tvg-lobby">
      <div class="tvg-lobby-title">{title}</div>
      <div class="tvg-lobby-main">
        <div class="tvg-lobby-qr">
          <Qr rows={join.qr} label={`QR code to join room ${room.code}`} />
        </div>
        <div class="tvg-lobby-how">
          <div class="tvg-lobby-step">Scan with your phone camera</div>
          <div class="tvg-lobby-or">or open</div>
          <div class="tvg-lobby-address">{typedJoinAddress(join.url)}</div>
          <div class="tvg-lobby-or">and enter</div>
          <div class="tvg-lobby-code" data-testid="room-code" data-join-url={join.url}>
            {room.code}
          </div>
        </div>
      </div>
      <div class="tvg-lobby-foot">
        <div class="tvg-players">
          {room.players.map((player) => (
            <span key={player.id} class={`tvg-player${player.connected ? '' : ' tvg-player-off'}`}>
              {player.name}
              {player.vip && <span class="tvg-vip"> ★</span>}
            </span>
          ))}
        </div>
        <div class="tvg-hint">{lobbyHint(room.players, game)}</div>
      </div>
    </div>
  )
}

function DebugPanel({ client, platform }: { client: RoomClient; platform: Platform }): JSX.Element {
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    const off = onErrorsChanged(() => tick((n) => n + 1))
    return () => {
      clearInterval(timer)
      off()
    }
  }, [])
  const errors = recentErrors()
  return (
    <div class="tvg-debug">
      <div>
        {client.status} · room {client.code ?? '-'} · {client.room ? `${client.room.players.length} players` : 'no room'} · platform {platform.name}
      </div>
      <div>
        viewport {window.innerWidth}x{window.innerHeight} @{window.devicePixelRatio || 1} · clock offset {Math.round(client.serverNow() - Date.now())} ms ·
        webOS services {'PalmServiceBridge' in window ? 'reachable' : 'not reachable'} · {window.top === window ? 'top page' : 'in a frame'}
      </div>
      <div>{navigator.userAgent}</div>
      {errors.slice(-3).map((error) => (
        <div key={`${error.at}${error.message}`} class="tvg-debug-error">
          {error.message}
        </div>
      ))}
    </div>
  )
}
