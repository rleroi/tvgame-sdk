import { connect } from '@tvgame/client'
import type { ClientError, RoomClient, StorageLike } from '@tvgame/client'
import { MAX_NAME_LENGTH, normalizeRoomCode, ROOM_CODE_LENGTH } from '@tvgame/protocol'
import type { ComponentChildren, JSX } from 'preact'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { defaultSocketUrl, GameMount, useRoomClient } from './common.tsx'
import type { AnyGameClient } from './common.tsx'
import { browserPlatform } from './platform.ts'

export interface ControllerShellProps {
  /** Controller-side game clients by game id. */
  games: Record<string, AnyGameClient<'player'>>
  /** WebSocket URL of the room server. Default: `/ws` on the page's own host. */
  url?: string
  /** Room code from the page address, when the phone arrived by QR code. */
  code?: string
  title?: string
  /** Called with the room code in use, so the app can keep the address bar in step. */
  onCode?: (code: string | null) => void
  /** Extra controls for the bar at the top of a joined phone, for example a full-screen button. */
  bar?: ComponentChildren
  /** A page with advice about Wi-Fi, linked from the weak-connection hint. Opens in a new tab. No link without it. */
  connectionHelpUrl?: string
}

interface Attempt {
  code: string
  name: string
  /** Bumped for every new try, so the same code and name still reconnect. */
  n: number
}

const NAME_KEY = 'tvgame:name'
const SESSION_KEY = 'tvgame:player'

function storedSessionCode(storage: StorageLike | null): string | null {
  try {
    const parsed = JSON.parse(storage?.getItem(SESSION_KEY) ?? 'null') as { code?: unknown } | null
    return parsed && typeof parsed.code === 'string' ? parsed.code : null
  } catch {
    return null
  }
}

/**
 * The phone side of a room: asks for a name, joins, shows the lobby (with game choice and start
 * for the first player) and mounts the running game's controller.
 */
export function ControllerShell(props: ControllerShellProps): JSX.Element {
  const platform = useMemo(() => browserPlatform(), [])
  const storage = platform.storage
  const urlCode = useMemo(() => (props.code ? normalizeRoomCode(props.code) : null), [props.code])
  const [name, setName] = useState(() => {
    try {
      return storage?.getItem(NAME_KEY) ?? ''
    } catch {
      return ''
    }
  })
  const [problem, setProblem] = useState<string | null>(props.code && !urlCode ? 'That room code does not look right.' : null)
  // A phone that reloads mid-game goes straight back in, without asking for the name again.
  const [attempt, setAttempt] = useState<Attempt | null>(() =>
    urlCode && storedSessionCode(storage) === urlCode ? { code: urlCode, name, n: 0 } : null,
  )

  const begin = (code: string, playerName: string): void => {
    setName(playerName)
    try {
      storage?.setItem(NAME_KEY, playerName)
    } catch {
      /* the name is then asked again next time */
    }
    setProblem(null)
    props.onCode?.(code)
    setAttempt((previous) => ({ code, name: playerName, n: (previous?.n ?? 0) + 1 }))
  }

  return (
    <div class="tvc">
      {attempt === null ? (
        <JoinForm title={props.title ?? 'Join the game'} code={urlCode} name={name} problem={problem} onJoin={begin} />
      ) : (
        <Session
          key={attempt.n}
          attempt={attempt}
          url={props.url ?? defaultSocketUrl()}
          storage={storage}
          games={props.games}
          bar={props.bar}
          connectionHelpUrl={props.connectionHelpUrl}
          keepAwake={platform.keepAwake}
          onStopped={(error, left) => {
            setAttempt(null)
            setProblem(left ? null : error ? error.msg : null)
            if (left || error?.code === 'ROOM_NOT_FOUND' || error?.code === 'ROOM_CLOSED') props.onCode?.(null)
          }}
        />
      )}
    </div>
  )
}

function JoinForm(props: { title: string; code: string | null; name: string; problem: string | null; onJoin: (code: string, name: string) => void }): JSX.Element {
  const [code, setCode] = useState(props.code ?? '')
  const [name, setName] = useState(props.name)
  const [problem, setProblem] = useState(props.problem)
  useEffect(() => setProblem(props.problem), [props.problem])

  const submit = (event: Event): void => {
    event.preventDefault()
    const normalized = normalizeRoomCode(code)
    const trimmed = name.trim()
    if (!normalized) return setProblem(`Room codes are ${ROOM_CODE_LENGTH} letters. Check the TV.`)
    if (!trimmed) return setProblem('Enter your name.')
    props.onJoin(normalized, trimmed)
  }

  return (
    <form class="tvc-join" onSubmit={submit} noValidate>
      <h1 class="tvc-title">{props.title}</h1>
      <label class="tvc-field">
        <span>Room code</span>
        <input
          class="tvc-input tvc-input-code"
          name="code"
          value={code}
          onInput={(event) => setCode(event.currentTarget.value.toUpperCase())}
          maxLength={ROOM_CODE_LENGTH}
          autocomplete="off"
          autocapitalize="characters"
          autocorrect="off"
          spellcheck={false}
          placeholder="ABCD"
          aria-label="Room code"
        />
      </label>
      <label class="tvc-field">
        <span>Your name</span>
        <input
          class="tvc-input"
          name="name"
          value={name}
          onInput={(event) => setName(event.currentTarget.value)}
          maxLength={MAX_NAME_LENGTH}
          autocomplete="nickname"
          enterkeyhint="go"
          aria-label="Your name"
        />
      </label>
      {problem !== null && (
        <p class="tvc-problem" role="alert">
          {problem}
        </p>
      )}
      <button class="tvc-button tvc-button-main" type="submit">
        Join
      </button>
    </form>
  )
}

interface SessionProps {
  attempt: Attempt
  url: string
  storage: StorageLike | null
  games: Record<string, AnyGameClient<'player'>>
  bar?: ComponentChildren
  connectionHelpUrl?: string
  keepAwake: (on: boolean) => void
  onStopped: (error: ClientError | null, left: boolean) => void
}

function Session(props: SessionProps): JSX.Element {
  const { attempt } = props
  const client = useRoomClient(
    () => connect({ url: props.url, role: 'player', code: attempt.code, name: attempt.name || undefined, storage: props.storage }),
    [],
  )
  const [toast, setToast] = useState<string | null>(null)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = client.on('error', (error) => {
      if (error.fatal) {
        if (error.code === 'BAD_VERSION') {
          location.reload()
          return
        }
        props.onStopped(error, false)
        return
      }
      setToast(error.msg)
      clearTimeout(timer)
      timer = setTimeout(() => setToast(null), 3500)
    })
    return () => {
      off()
      clearTimeout(timer)
    }
  }, [client])

  // Keep the phone awake while it is a controller; a locked phone drops out of the game.
  useEffect(() => {
    props.keepAwake(true)
    return () => props.keepAwake(false)
  }, [])

  const room = client.room
  const me = client.me
  if (!room || !me) {
    return (
      <div class="tvc-center">
        <p class="tvc-big">{client.status === 'reconnecting' ? 'Reconnecting' : 'Joining'}</p>
      </div>
    )
  }
  const game = room.phase === 'playing' && room.game ? props.games[room.game] : undefined

  return (
    <div class="tvc-session">
      <header class="tvc-bar">
        <span class="tvc-bar-name">{me.name}</span>
        <span class="tvc-bar-code">{room.code}</span>
        {/* Only during a game: that is when it matters, and when the phone pings steadily enough to judge fairly. */}
        {client.link !== 'good' && client.status === 'open' && room.phase === 'playing' && <WeakSignal bad={client.link === 'bad'} roundTripMs={client.roundTripMs} helpUrl={props.connectionHelpUrl} />}
        {props.bar}
        {room.phase === 'playing' && me.vip && <EndButton onEnd={() => client.lobby.end()} />}
      </header>
      {client.status === 'reconnecting' && <div class="tvc-banner">Reconnecting</div>}
      {toast !== null && (
        <div class="tvc-toast" role="status">
          {toast}
        </div>
      )}
      <main class="tvc-main">
        {room.phase === 'lobby' ? (
          <LobbyScreen
            client={client}
            onLeave={() => {
              client.leave()
              props.onStopped(null, true)
            }}
          />
        ) : !me.playing ? (
          <div class="tvc-center">
            <p class="tvc-big">Game in progress</p>
            <p>You are in for the next one.</p>
          </div>
        ) : game && room.game ? (
          <GameMount client={client} gameId={room.game} game={game} />
        ) : (
          <div class="tvc-center">
            <p>This page cannot show the selected game. Reload it to update.</p>
          </div>
        )}
      </main>
    </div>
  )
}

/**
 * Shown in the bar while this phone's own link to the server is slow: its buttons will feel late,
 * whatever the TV does. Tapping it says so, and what to try.
 */
function WeakSignal({ bad, roundTripMs, helpUrl }: { bad: boolean; roundTripMs: number | null; helpUrl?: string }): JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        class={`tvc-signal${bad ? ' tvc-signal-bad' : ''}`}
        aria-label="Weak connection on this phone"
        aria-expanded={open}
        data-testid="weak-signal"
        onClick={() => setOpen(!open)}
      >
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
          <path d="M2.5 9.5a14 14 0 0 1 19 0" opacity="0.35" />
          <path d="M6 13a9 9 0 0 1 12 0" opacity="0.35" />
          <path d="M9.5 16.5a4 4 0 0 1 5 0" />
          <path d="M12 20h.01" />
          <path d="M19.5 14v4M19.5 21h.01" />
        </svg>
      </button>
      {open && (
        <div class="tvc-signal-tip" role="dialog" aria-label="Weak connection">
          <p class="tvc-signal-title">Weak connection on this phone</p>
          <p>Your taps may reach the game late{roundTripMs !== null ? ` (answers take about ${Math.round(roundTripMs)} ms)` : ''}. It is this phone's Wi-Fi, not the TV.</p>
          <ul>
            <li>Move closer to the Wi-Fi router.</li>
            <li>Use the 5 GHz network if there is one.</li>
            <li>Turn off battery saver, and stop downloads or video on this phone.</li>
          </ul>
          <div class="tvc-signal-actions">
            {helpUrl && (
              <a class="tvc-signal-link" href={helpUrl} target="_blank" rel="noopener noreferrer">
                More tips
              </a>
            )}
            <button type="button" class="tvc-button tvc-button-small" onClick={() => setOpen(false)}>
              Close
            </button>
          </div>
        </div>
      )}
    </>
  )
}

function EndButton({ onEnd }: { onEnd: () => void }): JSX.Element {
  const [asking, setAsking] = useState(false)
  if (!asking) {
    return (
      <button class="tvc-button tvc-button-small" type="button" onClick={() => setAsking(true)}>
        End game
      </button>
    )
  }
  return (
    <span class="tvc-confirm">
      <button class="tvc-button tvc-button-small tvc-button-danger" type="button" onClick={onEnd}>
        End for everyone
      </button>
      <button class="tvc-button tvc-button-small" type="button" onClick={() => setAsking(false)}>
        Keep playing
      </button>
    </span>
  )
}

function LobbyScreen({ client, onLeave }: { client: RoomClient; onLeave: () => void }): JSX.Element {
  const room = client.room!
  const me = client.me!
  const selected = client.games.find((g) => g.id === room.game)
  const count = room.players.length
  const vip = room.players.find((p) => p.vip)
  const canStart = selected !== undefined && count >= selected.minPlayers && count <= selected.maxPlayers

  let startHint = ''
  if (selected && count < selected.minPlayers) {
    const missing = selected.minPlayers - count
    startHint = `Needs ${missing} more ${missing === 1 ? 'player' : 'players'}.`
  } else if (selected && count > selected.maxPlayers) {
    startHint = `At most ${selected.maxPlayers} players.`
  }

  return (
    <div class="tvc-lobby">
      <p class="tvc-big">You are in, {me.name}</p>
      <ul class="tvc-players">
        {room.players.map((player) => (
          <li key={player.id} class={player.connected ? '' : 'tvc-off'}>
            {player.name}
            {player.vip ? ' ★' : ''}
          </li>
        ))}
      </ul>
      {me.vip ? (
        <div class="tvc-vip">
          <p>You are first in, so you run the room.</p>
          <div class="tvc-games" role="radiogroup" aria-label="Game">
            {client.games.map((game) => (
              <button
                key={game.id}
                type="button"
                role="radio"
                aria-checked={game.id === room.game}
                class={`tvc-button tvc-game${game.id === room.game ? ' tvc-game-on' : ''}`}
                onClick={() => client.lobby.selectGame(game.id)}
              >
                {game.name}
              </button>
            ))}
          </div>
          <button class="tvc-button tvc-button-main" type="button" disabled={!canStart} onClick={() => client.lobby.start()}>
            {selected ? `Start ${selected.name}` : 'Start'}
          </button>
          {startHint && <p class="tvc-hint">{startHint}</p>}
        </div>
      ) : (
        <p class="tvc-hint">
          Waiting for {vip ? vip.name : 'the first player'} to start{selected ? ` ${selected.name}` : ''}.
        </p>
      )}
      <button class="tvc-link" type="button" onClick={onLeave}>
        Leave room
      </button>
    </div>
  )
}
