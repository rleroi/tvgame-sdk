import { encode, normalizeRoomCode, parseServerMessage, PROTOCOL_VERSION } from '@tvgame/protocol'
import type { ClientMessage, ErrorCode, GameInfo, JoinInfo, PlayerInfo, Role, RoomPhase, ServerMessage } from '@tvgame/protocol'
import { Emitter } from './emitter.ts'

export type Status = 'connecting' | 'open' | 'reconnecting' | 'closed'

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/** The part of the WebSocket API the client uses. Browsers' WebSocket and Node's both fit. */
export interface WebSocketLike {
  readonly readyState: number
  onopen: ((event: never) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: ((event: never) => void) | null
  onerror: ((event: never) => void) | null
  send(data: string): void
  close(code?: number, reason?: string): void
}
export type WebSocketConstructor = new (url: string) => WebSocketLike

export interface TimerApi {
  now(): number
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface ConnectOptions {
  /** WebSocket URL of the room server, for example `wss://play.example.com/ws`. */
  url: string
  role: Role
  /** Player only: the room to join. */
  code?: string
  /** Player only: display name. Needed to join; optional when a stored session can be resumed. */
  name?: string
  /** Where session tokens are kept so a reload can resume. Default: localStorage in browsers, memory elsewhere. `null` forces memory. */
  storage?: StorageLike | null
  /** Prefix for storage keys. Default `tvgame`. */
  storageKey?: string
  WebSocket?: WebSocketConstructor
  timers?: TimerApi
  /** Default 10 000. */
  pingIntervalMs?: number
  /** Reconnect if the server has been silent this long. Default 25 000. */
  silenceTimeoutMs?: number
  /** Give up on a connection attempt that has not completed its handshake after this long, and retry. Default 6 000. */
  handshakeTimeoutMs?: number
}

export interface RoomState {
  code: string
  phase: RoomPhase
  /** Game selected in the lobby, or running. */
  game: string | null
  players: PlayerInfo[]
}

export interface GameView {
  game: string
  data: unknown
}

export interface ClientError {
  code: ErrorCode
  msg: string
  /** True when the client has stopped: the room is gone, the name is taken, the app is outdated... */
  fatal: boolean
}

export type ClientEvents = {
  status: [status: Status]
  /** The handshake completed (also after every reconnect). */
  welcome: []
  room: [room: RoomState]
  /** `null` when the game ended and the room is back in the lobby. */
  view: [view: GameView | null]
  event: [name: string, data: unknown, game: string]
  stream: [name: string, items: readonly unknown[], reset: boolean, game: string]
  error: [error: ClientError]
}

export interface RoomClient {
  readonly role: Role
  readonly status: Status
  readonly room: RoomState | null
  readonly code: string | null
  readonly playerId: string | null
  /** This player's entry in the room, for players. */
  readonly me: PlayerInfo | null
  readonly join: JoinInfo | null
  readonly games: readonly GameInfo[]
  readonly view: GameView | null
  /** The error that stopped the client, if any. */
  readonly error: ClientError | null
  on<E extends keyof ClientEvents>(event: E, listener: (...args: ClientEvents[E]) => void): () => void
  /** Sends a game action. Returns false if it could not be sent (not connected). */
  act(action: string, payload?: unknown): boolean
  readonly lobby: {
    selectGame(game: string): boolean
    start(): boolean
    end(): boolean
    kick(playerId: string): boolean
  }
  /** Items received so far on a stream of the running game. */
  stream(name: string): readonly unknown[]
  /** Id of the game the buffered streams belong to. */
  readonly streamGame: string | null
  /** Current server time in ms, estimated from pings. Use it for countdowns. */
  serverNow(): number
  /** Checks the connection now and reconnects at once if it is down. Call when the page becomes visible. */
  nudge(): void
  /** Disconnects but keeps the stored session, so a later connect() resumes. */
  close(): void
  /** Disconnects and forgets the stored session. */
  leave(): void
}

const BACKOFF_MS = [500, 1000, 2000, 4000, 5000]
const SLOW_RETRY_MS = 10_000
const NUDGE_TIMEOUT_MS = 3_000
const OPEN = 1

function memoryStorage(): StorageLike {
  const data: Record<string, string> = {}
  return {
    getItem: (key) => (Object.prototype.hasOwnProperty.call(data, key) ? data[key]! : null),
    setItem: (key, value) => {
      data[key] = value
    },
    removeItem: (key) => {
      delete data[key]
    },
  }
}

function defaultStorage(): StorageLike {
  // Storage access throws in some private modes and embedded browsers; fall back to memory.
  try {
    if (typeof document !== 'undefined' && typeof localStorage !== 'undefined') {
      localStorage.setItem('tvgame:probe', '1')
      localStorage.removeItem('tvgame:probe')
      return localStorage
    }
  } catch {
    /* fall through */
  }
  return memoryStorage()
}

interface SavedSession {
  code: string
  token: string
}

/** Opens a connection to a room and keeps it alive: reconnects, resumes, and syncs the clock. */
export function connect(options: ConnectOptions): RoomClient {
  const SocketCtor = options.WebSocket ?? (globalThis as { WebSocket?: WebSocketConstructor }).WebSocket
  if (!SocketCtor) throw new Error('@tvgame/client: no WebSocket implementation available; pass options.WebSocket')
  const timers: TimerApi = options.timers ?? {
    now: () => Date.now(),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  }
  const storage = options.storage === null ? memoryStorage() : (options.storage ?? defaultStorage())
  const sessionKey = `${options.storageKey ?? 'tvgame'}:${options.role}`
  const pingIntervalMs = options.pingIntervalMs ?? 10_000
  const silenceTimeoutMs = options.silenceTimeoutMs ?? 25_000
  const handshakeTimeoutMs = options.handshakeTimeoutMs ?? 6_000
  const role = options.role
  const wantedCode = options.code === undefined ? null : (normalizeRoomCode(options.code) ?? options.code)

  const emitter = new Emitter<ClientEvents>()
  let socket: WebSocketLike | null = null
  let status: Status = 'connecting'
  let stopped = false
  let bound = false
  let resuming = false
  let attempt = 0
  let reconnectTimer: unknown = null
  let pingTimer: unknown = null
  let nudgeTimer: unknown = null
  let handshakeTimer: unknown = null
  let lastMessageAt = 0
  let messagesSeen = 0

  let room: RoomState | null = null
  let code: string | null = null
  let playerId: string | null = null
  let join: JoinInfo | null = null
  let games: GameInfo[] = []
  let view: GameView | null = null
  let streamGame: string | null = null
  let streams: Record<string, unknown[]> = {}
  let lastError: ClientError | null = null

  let clockOffset = 0
  let bestRoundTrip = Infinity

  // ----- storage ------------------------------------------------------------

  function readSession(): SavedSession | null {
    try {
      const raw = storage.getItem(sessionKey)
      if (!raw) return null
      const parsed = JSON.parse(raw) as Partial<SavedSession> | null
      if (parsed && typeof parsed.code === 'string' && typeof parsed.token === 'string') return { code: parsed.code, token: parsed.token }
    } catch {
      /* unreadable entry: treat as absent */
    }
    return null
  }

  function writeSession(session: SavedSession): void {
    try {
      storage.setItem(sessionKey, JSON.stringify(session))
    } catch {
      /* storage full or blocked: the session then lasts until reload */
    }
  }

  function clearSession(): void {
    try {
      storage.removeItem(sessionKey)
    } catch {
      /* nothing to do */
    }
  }

  // ----- helpers ------------------------------------------------------------

  function setStatus(next: Status): void {
    if (status === next) return
    status = next
    emitter.emit('status', next)
  }

  function sendRaw(message: ClientMessage): boolean {
    if (!socket || socket.readyState !== OPEN) return false
    try {
      socket.send(encode(message))
      return true
    } catch {
      return false
    }
  }

  function sendBound(message: ClientMessage): boolean {
    return bound && sendRaw(message)
  }

  function clearTimers(): void {
    for (const handle of [reconnectTimer, pingTimer, nudgeTimer, handshakeTimer]) if (handle !== null) timers.clearTimeout(handle)
    reconnectTimer = pingTimer = nudgeTimer = handshakeTimer = null
  }

  function resetGameState(): void {
    streamGame = null
    streams = {}
    if (view !== null) {
      view = null
      emitter.emit('view', null)
    }
  }

  /** Stops for good and reports why. */
  function fail(error: { code: ErrorCode; msg: string }): void {
    lastError = { code: error.code, msg: error.msg, fatal: true }
    stopped = true
    emitter.emit('error', lastError)
    shutdown()
  }

  function shutdown(): void {
    clearTimers()
    const current = socket
    socket = null
    bound = false
    if (current) {
      current.onopen = current.onmessage = current.onclose = current.onerror = null
      try {
        current.close(1000)
      } catch {
        /* already closed */
      }
    }
    setStatus('closed')
  }

  // ----- handshake ------------------------------------------------------------

  function sendJoin(): void {
    if (wantedCode === null) return fail({ code: 'ROOM_NOT_FOUND', msg: 'No room code given.' })
    if (!options.name) return fail({ code: 'NAME_INVALID', msg: 'Enter a name.' })
    sendRaw({ t: 'join', v: PROTOCOL_VERSION, code: wantedCode, name: options.name })
  }

  function handshake(): void {
    const saved = readSession()
    if (role === 'host') {
      if (saved) {
        resuming = true
        sendRaw({ t: 'resume', v: PROTOCOL_VERSION, code: saved.code, token: saved.token })
      } else {
        sendRaw({ t: 'create', v: PROTOCOL_VERSION })
      }
      return
    }
    if (saved && saved.code === wantedCode) {
      resuming = true
      sendRaw({ t: 'resume', v: PROTOCOL_VERSION, code: saved.code, token: saved.token })
    } else {
      sendJoin()
    }
  }

  function handshakeError(message: Extract<ServerMessage, { t: 'err' }>): void {
    if (resuming && (message.code === 'BAD_TOKEN' || message.code === 'ROOM_NOT_FOUND')) {
      // The stored session is dead (room expired, or the seat was taken over). Start fresh on the same socket.
      resuming = false
      clearSession()
      if (role === 'host') {
        sendRaw({ t: 'create', v: PROTOCOL_VERSION })
        return
      }
      if (message.code === 'BAD_TOKEN' && options.name) {
        sendJoin()
        return
      }
    }
    if (message.code === 'RATE_LIMITED' || message.code === 'SERVER_FULL') {
      // Temporary: tell the UI, then retry slowly instead of hammering the server.
      emitter.emit('error', { code: message.code, msg: message.msg, fatal: false })
      attempt = BACKOFF_MS.length
      const current = socket
      scheduleReconnect(SLOW_RETRY_MS)
      if (current) {
        current.onopen = current.onmessage = current.onclose = current.onerror = null
        try {
          current.close(1000)
        } catch {
          /* already closed */
        }
      }
      return
    }
    fail(message)
  }

  // ----- messages ------------------------------------------------------------

  function handle(message: ServerMessage): void {
    switch (message.t) {
      case 'welcome':
        bound = true
        resuming = false
        attempt = 0
        if (handshakeTimer !== null) timers.clearTimeout(handshakeTimer)
        handshakeTimer = null
        code = message.code
        playerId = message.playerId ?? null
        join = message.join
        games = message.games
        writeSession({ code: message.code, token: message.token })
        if (bestRoundTrip === Infinity) clockOffset = message.s - timers.now()
        setStatus('open')
        emitter.emit('welcome')
        ping()
        return
      case 'room': {
        const previousGame = room?.phase === 'playing' ? room.game : null
        room = { code: message.code, phase: message.phase, game: message.game, players: message.players }
        if (message.phase === 'lobby' || message.game !== previousGame) resetGameState()
        emitter.emit('room', room)
        return
      }
      case 'view':
        view = { game: message.g, data: message.d }
        emitter.emit('view', view)
        return
      case 'evt':
        emitter.emit('event', message.e, message.d, message.g)
        return
      case 'stream': {
        if (streamGame !== message.g) {
          streamGame = message.g
          streams = {}
        }
        const log = message.r || !streams[message.n] ? (streams[message.n] = []) : streams[message.n]!
        for (const item of message.d) log.push(item)
        emitter.emit('stream', message.n, message.d, message.r === 1, message.g)
        return
      }
      case 'pong': {
        const now = timers.now()
        const roundTrip = now - message.c
        // The fastest round trip has the least queueing in it, so it gives the best estimate.
        if (roundTrip >= 0 && roundTrip <= bestRoundTrip) {
          bestRoundTrip = roundTrip
          clockOffset = message.s + roundTrip / 2 - now
        }
        return
      }
      case 'err':
        if (!bound) return handshakeError(message)
        if (message.code === 'KICKED' || message.code === 'ROOM_CLOSED') {
          clearSession()
          return fail(message)
        }
        emitter.emit('error', { code: message.code, msg: message.msg, fatal: false })
        return
    }
  }

  // ----- connection ------------------------------------------------------------

  function ping(): void {
    if (pingTimer !== null) timers.clearTimeout(pingTimer)
    pingTimer = timers.setTimeout(ping, pingIntervalMs)
    if (timers.now() - lastMessageAt > silenceTimeoutMs) {
      dropSocket()
      return
    }
    sendRaw({ t: 'ping', c: timers.now() })
  }

  function scheduleReconnect(delayMs?: number): void {
    if (stopped) return
    clearTimers()
    socket = null
    bound = false
    setStatus('reconnecting')
    const base = delayMs ?? BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!
    attempt++
    // Jitter, so a room full of phones does not reconnect in the same millisecond after a server restart.
    reconnectTimer = timers.setTimeout(open, delayMs === undefined ? base * (0.8 + Math.random() * 0.4) : base)
  }

  /** Abandons the current socket as dead and reconnects. */
  function dropSocket(): void {
    const current = socket
    if (current) {
      current.onopen = current.onmessage = current.onclose = current.onerror = null
      try {
        current.close(4000, 'client timeout')
      } catch {
        /* already closed */
      }
    }
    scheduleReconnect()
  }

  function open(): void {
    reconnectTimer = null
    if (stopped) return
    let ws: WebSocketLike
    try {
      ws = new SocketCtor!(options.url)
    } catch {
      scheduleReconnect()
      return
    }
    socket = ws
    bound = false
    resuming = false
    // A link can be dead in a way that never produces a close event: the connection hangs while opening,
    // or opens and then swallows everything. Without this timer the client would wait on it forever.
    handshakeTimer = timers.setTimeout(() => {
      handshakeTimer = null
      if (socket === ws && !bound) dropSocket()
    }, handshakeTimeoutMs)
    ws.onopen = () => {
      if (socket !== ws) return
      lastMessageAt = timers.now()
      handshake()
    }
    ws.onmessage = (event) => {
      if (socket !== ws || typeof event.data !== 'string') return
      lastMessageAt = timers.now()
      messagesSeen++
      const message = parseServerMessage(event.data)
      if (message) handle(message)
    }
    ws.onclose = () => {
      if (socket !== ws) return
      scheduleReconnect()
    }
    ws.onerror = () => {
      /* a close event always follows; reconnecting is handled there */
    }
  }

  function nudge(): void {
    if (stopped) return
    if (status === 'reconnecting') {
      if (reconnectTimer !== null) timers.clearTimeout(reconnectTimer)
      attempt = 0
      open()
      return
    }
    if (status !== 'open' || nudgeTimer !== null) return
    // Count messages rather than compare timestamps: two events can share a millisecond.
    const seenBefore = messagesSeen
    sendRaw({ t: 'ping', c: timers.now() })
    nudgeTimer = timers.setTimeout(() => {
      nudgeTimer = null
      if (messagesSeen === seenBefore) dropSocket()
    }, NUDGE_TIMEOUT_MS)
  }

  // A phone that was locked or a TV that slept may hold a dead socket; check as soon as the page is back.
  const onVisible = (): void => {
    if (typeof document === 'undefined' || !document.hidden) nudge()
  }
  const hasDom = typeof document !== 'undefined' && typeof window !== 'undefined' && typeof window.addEventListener === 'function'
  if (hasDom) {
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)
  }
  function removeDomListeners(): void {
    if (!hasDom) return
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('online', onVisible)
  }

  open()

  return {
    role,
    get status() {
      return status
    },
    get room() {
      return room
    },
    get code() {
      return code
    },
    get playerId() {
      return playerId
    },
    get me() {
      if (!room || playerId === null) return null
      for (const player of room.players) if (player.id === playerId) return player
      return null
    },
    get join() {
      return join
    },
    get games() {
      return games
    },
    get view() {
      return view
    },
    get error() {
      return lastError
    },
    get streamGame() {
      return streamGame
    },
    on: (event, listener) => emitter.on(event, listener),
    act: (action, payload) => sendBound(payload === undefined ? { t: 'act', a: action } : { t: 'act', a: action, p: payload }),
    lobby: {
      selectGame: (game) => sendBound({ t: 'lobby', a: 'selectGame', game }),
      start: () => sendBound({ t: 'lobby', a: 'start' }),
      end: () => sendBound({ t: 'lobby', a: 'end' }),
      kick: (player) => sendBound({ t: 'lobby', a: 'kick', player }),
    },
    stream: (name) => streams[name] ?? [],
    serverNow: () => timers.now() + clockOffset,
    nudge,
    close() {
      stopped = true
      removeDomListeners()
      shutdown()
    },
    leave() {
      clearSession()
      stopped = true
      removeDomListeners()
      shutdown()
    },
  }
}
