import { GameSession } from '@tvgame/game'
import type { AnyGame, AttachOutput, Audience, ClientRef, Output, Player, Recipient } from '@tvgame/game'
import {
  encode,
  encodeView,
  normalizeRoomCode,
  parseClientMessage,
  PROTOCOL_VERSION,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  sanitizeName,
  SUPPORTED_VERSIONS,
} from '@tvgame/protocol'
import type { ClientMessage, ErrorCode, GameInfo, JoinInfo, LobbyAction, PlayerInfo, Role, ServerMessage } from '@tvgame/protocol'
import { encodeQr } from './qr.ts'
import { CLOSE, DEFAULT_LIMITS } from './types.ts'
import type { Clock, Connection, ConnectionInfo, Limits, RoomServer, RoomServerOptions, RoomServerStats } from './types.ts'

type AnySession = GameSession<never, unknown>

/** A frame waiting to be written. Kept structured so a backlog can be coalesced. */
type Frame =
  /** welcome, err, pong: always delivered, in order. */
  | { kind: 'control'; text: string }
  /** Latest wins. */
  | { kind: 'room'; text: string }
  /** Latest wins. */
  | { kind: 'view'; text: string }
  /** Dropped under backpressure; events are lossy by contract. */
  | { kind: 'event'; text: string }
  /** Never dropped; consecutive appends are merged. */
  | { kind: 'stream'; game: string; name: string; reset: boolean; items: readonly unknown[]; text?: string }

interface PlayerSlot {
  readonly id: string
  name: string
  token: string
  client: Client | null
  vip: boolean
  /** Part of the running session. False for someone who joined mid-game when the game has no late join. */
  playing: boolean
}

interface Room {
  readonly code: string
  readonly origin: string
  readonly hostToken: string
  readonly join: JoinInfo
  readonly hosts: Set<Client>
  /** Join order. */
  readonly players: Map<string, PlayerSlot>
  readonly tokens: Map<string, PlayerSlot>
  nextPlayerNumber: number
  gameId: string | null
  session: AnySession | null
  wake: unknown
  vipTimer: unknown
  readonly createdAt: number
  emptySince: number | null
}

interface Client {
  readonly conn: Connection
  readonly origin: string
  readonly connectedAt: number
  room: Room | null
  role: Role | null
  slot: PlayerSlot | null
  tokens: number
  tokensAt: number
  lastSeen: number
  lastRateError: number
  badMessages: number
  queue: Frame[]
  gone: boolean
}

interface RateWindow {
  start: number
  count: number
}

const RATE_WINDOW_MS = 60_000
const FLUSH_INTERVAL_MS = 50

const defaultClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

function frameText(frame: Frame): string {
  if (frame.kind !== 'stream') return frame.text
  if (frame.text !== undefined) return frame.text
  const message: ServerMessage = frame.reset
    ? { t: 'stream', g: frame.game, n: frame.name, r: 1, d: [...frame.items] }
    : { t: 'stream', g: frame.game, n: frame.name, d: [...frame.items] }
  return encode(message)
}

/**
 * Creates a room server. It owns rooms, players, tokens, lobby rules, limits and game sessions,
 * and talks to clients only through the `Connection` interface.
 */
export function createRoomServer(options: RoomServerOptions): RoomServer {
  const limits: Limits = { ...DEFAULT_LIMITS, ...options.limits }
  const clock = options.clock ?? defaultClock
  const log = options.log ?? ((): void => {})
  const randomBytes = options.randomBytes ?? ((length: number): Uint8Array => crypto.getRandomValues(new Uint8Array(length)))
  const joinUrl = options.joinUrl ?? ((code: string, origin: string): string => `${origin}/j/${code}`)
  const qr = options.qr === undefined ? encodeQr : options.qr

  const games = new Map<string, AnyGame>()
  for (const game of options.games) {
    if (games.has(game.id)) throw new Error(`createRoomServer: duplicate game id "${game.id}"`)
    games.set(game.id, game)
  }
  if (games.size === 0) throw new Error('createRoomServer: at least one game is required')
  const gameInfos: GameInfo[] = [...games.values()].map((g) => ({
    id: g.id,
    name: g.name,
    minPlayers: g.players.min,
    maxPlayers: g.players.max,
  }))
  const defaultGameId = gameInfos[0]!.id

  const rooms = new Map<string, Room>()
  const clients = new Set<Client>()
  const backlogged = new Set<Client>()
  const createWindows = new Map<string, RateWindow>()
  const failureWindows = new Map<string, RateWindow>()
  let flushTimer: unknown = null
  let sweepTimer: unknown = null
  let closed = false

  // -------------------------------------------------------------------------
  // Randomness
  // -------------------------------------------------------------------------

  function randomToken(): string {
    let out = ''
    for (const byte of randomBytes(16)) out += byte.toString(16).padStart(2, '0')
    return out
  }

  function randomCode(): string {
    const size = ROOM_CODE_ALPHABET.length
    const fair = 256 - (256 % size) // reject bytes above this so every letter is equally likely
    let code = ''
    while (code.length < ROOM_CODE_LENGTH) {
      for (const byte of randomBytes(8)) {
        if (byte < fair && code.length < ROOM_CODE_LENGTH) code += ROOM_CODE_ALPHABET[byte % size]
      }
    }
    return code
  }

  function randomSeed(): number {
    const b = randomBytes(4)
    return ((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) | 0
  }

  // -------------------------------------------------------------------------
  // Sending, with backpressure
  // -------------------------------------------------------------------------

  function send(client: Client, frame: Frame): void {
    if (client.gone) return
    if (client.queue.length === 0 && client.conn.bufferedAmount <= limits.highWaterBytes) {
      client.conn.send(frameText(frame))
      return
    }
    switch (frame.kind) {
      case 'event':
        return
      case 'view':
      case 'room':
        client.queue = client.queue.filter((queued) => queued.kind !== frame.kind)
        client.queue.push(frame)
        break
      case 'stream': {
        if (frame.reset) {
          client.queue = client.queue.filter((queued) => !(queued.kind === 'stream' && queued.name === frame.name))
          client.queue.push(frame)
          break
        }
        const last = client.queue[client.queue.length - 1]
        if (last && last.kind === 'stream' && last.name === frame.name && last.game === frame.game) {
          client.queue[client.queue.length - 1] = { ...last, items: [...last.items, ...frame.items], text: undefined }
        } else {
          client.queue.push(frame)
        }
        break
      }
      case 'control':
        client.queue.push(frame)
        break
    }
    if (client.queue.length > limits.maxQueuedFrames) {
      log({ level: 'warn', msg: 'closing slow connection', room: client.room?.code })
      drop(client, CLOSE.SLOW_CONSUMER, 'too slow')
      return
    }
    backlogged.add(client)
    if (flushTimer === null) flushTimer = clock.setTimeout(flush, FLUSH_INTERVAL_MS)
  }

  function flush(): void {
    flushTimer = null
    for (const client of backlogged) {
      while (client.queue.length > 0 && client.conn.bufferedAmount <= limits.highWaterBytes) {
        client.conn.send(frameText(client.queue.shift()!))
      }
      if (client.queue.length === 0) backlogged.delete(client)
    }
    if (backlogged.size > 0 && !closed) flushTimer = clock.setTimeout(flush, FLUSH_INTERVAL_MS)
  }

  function sendMessage(client: Client, message: ServerMessage): void {
    send(client, { kind: 'control', text: encode(message) })
  }

  function fail(client: Client, code: ErrorCode, msg: string): void {
    sendMessage(client, { t: 'err', code, msg })
  }

  // -------------------------------------------------------------------------
  // Rate limits
  // -------------------------------------------------------------------------

  function windowFor(map: Map<string, RateWindow>, address: string): RateWindow {
    const now = clock.now()
    let window = map.get(address)
    if (!window || now - window.start >= RATE_WINDOW_MS) {
      window = { start: now, count: 0 }
      map.set(address, window)
    }
    return window
  }

  function allowMessage(client: Client): boolean {
    const now = clock.now()
    client.tokens = Math.min(limits.messageBurst, client.tokens + ((now - client.tokensAt) * limits.messagesPerSecond) / 1000)
    client.tokensAt = now
    if (client.tokens < 1) return false
    client.tokens -= 1
    return true
  }

  // -------------------------------------------------------------------------
  // Room state
  // -------------------------------------------------------------------------

  function playerInfos(room: Room): PlayerInfo[] {
    return [...room.players.values()].map((slot) => ({
      id: slot.id,
      name: slot.name,
      connected: slot.client !== null,
      vip: slot.vip,
      playing: slot.playing,
    }))
  }

  function broadcastRoom(room: Room): void {
    const text = encode({
      t: 'room',
      code: room.code,
      phase: room.session ? 'playing' : 'lobby',
      game: room.gameId,
      players: playerInfos(room),
    })
    for (const host of room.hosts) send(host, { kind: 'room', text })
    for (const slot of room.players.values()) if (slot.client) send(slot.client, { kind: 'room', text })
  }

  function welcome(client: Client, room: Room, role: Role, token: string, playerId?: string): void {
    const message: ServerMessage = {
      t: 'welcome',
      v: PROTOCOL_VERSION,
      role,
      code: room.code,
      token,
      join: room.join,
      games: gameInfos,
      s: clock.now(),
    }
    if (playerId !== undefined) message.playerId = playerId
    sendMessage(client, message)
  }

  function hasConnections(room: Room): boolean {
    if (room.hosts.size > 0) return true
    for (const slot of room.players.values()) if (slot.client) return true
    return false
  }

  /** Makes sure exactly one player is VIP, preferring whoever joined first and is online. */
  function ensureVip(room: Room): void {
    const slots = [...room.players.values()]
    if (slots.some((slot) => slot.vip)) return
    const next = slots.find((slot) => slot.client !== null) ?? slots[0]
    if (next) next.vip = true
  }

  function scheduleVipHandover(room: Room): void {
    if (room.vipTimer !== null) clock.clearTimeout(room.vipTimer)
    room.vipTimer = clock.setTimeout(() => {
      room.vipTimer = null
      const vip = [...room.players.values()].find((slot) => slot.vip)
      if (!vip || vip.client !== null) return
      const next = [...room.players.values()].find((slot) => slot.client !== null)
      if (!next) return
      vip.vip = false
      next.vip = true
      broadcastRoom(room)
    }, limits.vipHandoverMs)
  }

  function deleteRoom(room: Room, reason: string): void {
    if (room.wake !== null) clock.clearTimeout(room.wake)
    if (room.vipTimer !== null) clock.clearTimeout(room.vipTimer)
    room.wake = null
    room.vipTimer = null
    room.session = null
    rooms.delete(room.code)
    const remaining = [...room.hosts, ...[...room.players.values()].flatMap((slot) => (slot.client ? [slot.client] : []))]
    for (const client of remaining) {
      fail(client, 'ROOM_CLOSED', 'This room has closed.')
      client.room = null
      client.slot = null
      drop(client, CLOSE.ROOM_CLOSED, 'room closed')
    }
    log({ level: 'info', msg: 'room deleted', room: room.code, reason })
  }

  // -------------------------------------------------------------------------
  // Game sessions
  // -------------------------------------------------------------------------

  function clientsFor(room: Room, to: Recipient | Audience): Client[] {
    const out: Client[] = []
    if (to === 'host' || to === 'all') out.push(...room.hosts)
    if (to === 'players' || to === 'all') {
      for (const slot of room.players.values()) if (slot.playing && slot.client) out.push(slot.client)
    }
    if (typeof to === 'object') {
      for (const id of to.players) {
        const slot = room.players.get(id)
        if (slot?.playing && slot.client) out.push(slot.client)
      }
    }
    return out
  }

  function dispatch(room: Room, outputs: readonly Output[]): void {
    const game = room.session?.game.id ?? ''
    for (const output of outputs) {
      switch (output.kind) {
        case 'view': {
          const frame: Frame = { kind: 'view', text: encodeView(game, clock.now(), output.json) }
          const to: Recipient = output.to.role === 'host' ? 'host' : { players: [output.to.id] }
          for (const client of clientsFor(room, to)) send(client, frame)
          break
        }
        case 'event': {
          const frame: Frame = { kind: 'event', text: encode({ t: 'evt', g: game, e: output.name, d: output.data }) }
          for (const client of clientsFor(room, output.to)) send(client, frame)
          break
        }
        case 'stream': {
          const frame: Frame = { kind: 'stream', game, name: output.name, reset: output.reset, items: output.items }
          frame.text = frameText(frame)
          for (const client of clientsFor(room, output.to)) send(client, frame)
          break
        }
        case 'end':
          endSession(room, 'game ended')
          break
        case 'reject':
          log({ level: 'debug', msg: 'action rejected', room: room.code, player: output.player, action: output.action, reason: output.reason })
          break
        case 'fault':
          log({ level: 'error', msg: 'game handler failed', room: room.code, game, where: output.where, error: String(output.error) })
          break
      }
    }
  }

  function schedule(room: Room): void {
    if (room.wake !== null) {
      clock.clearTimeout(room.wake)
      room.wake = null
    }
    const at = room.session?.nextWakeAt()
    if (at === null || at === undefined) return
    room.wake = clock.setTimeout(() => {
      room.wake = null
      const session = room.session
      if (!session) return
      dispatch(room, session.advance(clock.now()))
      schedule(room)
    }, Math.max(0, at - clock.now()))
  }

  /** Feeds one input to the room's session, delivers what it produced and re-arms the wake timer. */
  function input(room: Room, apply: (session: AnySession, now: number) => Output[]): void {
    const session = room.session
    if (!session) return
    dispatch(room, apply(session, clock.now()))
    schedule(room)
  }

  function attach(client: Client, room: Room): void {
    const session = room.session
    if (!session) return
    const ref: ClientRef | null =
      client.role === 'host' ? { role: 'host' } : client.slot?.playing ? { role: 'player', id: client.slot.id } : null
    if (!ref) return
    const outputs: AttachOutput[] = session.attach(clock.now(), ref)
    for (const output of outputs) {
      if (output.kind === 'view') {
        send(client, { kind: 'view', text: encodeView(session.game.id, clock.now(), output.json) })
      } else {
        send(client, { kind: 'stream', game: session.game.id, name: output.name, reset: true, items: output.items })
      }
    }
  }

  function startSession(client: Client, room: Room): void {
    if (room.session) return fail(client, 'BAD_STATE', 'A game is already running.')
    const game = room.gameId ? games.get(room.gameId) : undefined
    if (!game) return fail(client, 'UNKNOWN_GAME', 'Pick a game first.')
    const count = room.players.size
    if (count < game.players.min || count > game.players.max) {
      const range = game.players.min === game.players.max ? `${game.players.min}` : `${game.players.min} to ${game.players.max}`
      return fail(client, 'PLAYER_COUNT', `${game.name} needs ${range} players.`)
    }
    const players: Player[] = []
    for (const slot of room.players.values()) {
      slot.playing = true
      players.push({ id: slot.id, name: slot.name, connected: slot.client !== null })
    }
    let session: AnySession
    try {
      session = GameSession.create(game, { now: clock.now(), seed: randomSeed(), players }) as AnySession
    } catch (error) {
      log({ level: 'error', msg: 'game setup failed', room: room.code, game: game.id, error: String(error) })
      return fail(client, 'BAD_STATE', 'The game failed to start.')
    }
    room.session = session
    log({ level: 'info', msg: 'game started', room: room.code, game: game.id, players: players.length })
    broadcastRoom(room)
    input(room, (s, now) => s.start(now))
  }

  function endSession(room: Room, reason: string): void {
    if (!room.session) return
    log({ level: 'info', msg: 'game over', room: room.code, game: room.session.game.id, reason })
    room.session = null
    if (room.wake !== null) clock.clearTimeout(room.wake)
    room.wake = null
    for (const slot of room.players.values()) slot.playing = true
    broadcastRoom(room)
  }

  // -------------------------------------------------------------------------
  // Handshake: create, join, resume
  // -------------------------------------------------------------------------

  function versionOk(client: Client, version: number): boolean {
    if (SUPPORTED_VERSIONS.includes(version)) return true
    fail(client, 'BAD_VERSION', 'This app is out of date. Reload to update.')
    return false
  }

  function bind(client: Client, room: Room, role: Role, slot: PlayerSlot | null): void {
    client.room = room
    client.role = role
    client.slot = slot
    room.emptySince = null
    if (role === 'host') room.hosts.add(client)
    else if (slot) slot.client = client
  }

  function handleCreate(client: Client): void {
    const address = client.conn.remoteAddress
    const window = windowFor(createWindows, address)
    if (window.count >= limits.roomCreatesPerMinutePerAddress) return fail(client, 'RATE_LIMITED', 'Too many rooms created. Wait a minute.')
    if (rooms.size >= limits.maxRooms) return fail(client, 'SERVER_FULL', 'The server is full. Try again later.')
    window.count++

    let code = randomCode()
    while (rooms.has(code)) code = randomCode()
    const url = joinUrl(code, client.origin)
    const room: Room = {
      code,
      origin: client.origin,
      hostToken: randomToken(),
      join: { url, qr: qr ? qr(url) : [] },
      hosts: new Set(),
      players: new Map(),
      tokens: new Map(),
      nextPlayerNumber: 1,
      gameId: defaultGameId,
      session: null,
      wake: null,
      vipTimer: null,
      createdAt: clock.now(),
      emptySince: null,
    }
    rooms.set(code, room)
    bind(client, room, 'host', null)
    log({ level: 'info', msg: 'room created', room: code })
    welcome(client, room, 'host', room.hostToken)
    broadcastRoom(room)
  }

  /** Looks a room up for join/resume, counting misses against the address. */
  function findRoom(client: Client, rawCode: string): Room | null {
    const failures = windowFor(failureWindows, client.conn.remoteAddress)
    if (failures.count >= limits.joinFailuresPerMinutePerAddress) {
      fail(client, 'RATE_LIMITED', 'Too many attempts. Wait a minute.')
      return null
    }
    const code = normalizeRoomCode(rawCode)
    const room = code ? rooms.get(code) : undefined
    if (!room) {
      failures.count++
      fail(client, 'ROOM_NOT_FOUND', 'No room with that code.')
      return null
    }
    return room
  }

  function handleJoin(client: Client, message: Extract<ClientMessage, { t: 'join' }>): void {
    const room = findRoom(client, message.code)
    if (!room) return
    const name = sanitizeName(message.name)
    if (!name) return fail(client, 'NAME_INVALID', 'Enter a name.')

    const session = room.session
    const sameName = [...room.players.values()].find((slot) => slot.name.toLowerCase() === name.toLowerCase())
    let slot: PlayerSlot
    if (sameName) {
      // A phone that lost its token (private tab, cleared storage) gets its seat back by name,
      // but only while nobody is sitting in it.
      if (sameName.client !== null) return fail(client, 'NAME_TAKEN', 'That name is taken. Pick another.')
      slot = sameName
      room.tokens.delete(slot.token)
      slot.token = randomToken()
      room.tokens.set(slot.token, slot)
      bind(client, room, 'player', slot)
      welcome(client, room, 'player', slot.token, slot.id)
      broadcastRoom(room)
      if (slot.playing) input(room, (s, now) => s.playerConnection(now, slot.id, true))
      attach(client, room)
      return
    }

    if (room.players.size >= limits.maxPlayersPerRoom) return fail(client, 'ROOM_FULL', 'This room is full.')
    const lateJoin = session !== null && session.game.lateJoin === true && session.currentPlayers.length < session.game.players.max
    slot = {
      id: `p${room.nextPlayerNumber++}`,
      name,
      token: randomToken(),
      client: null,
      vip: false,
      playing: session === null || lateJoin,
    }
    room.players.set(slot.id, slot)
    room.tokens.set(slot.token, slot)
    bind(client, room, 'player', slot)
    ensureVip(room)
    log({ level: 'debug', msg: 'player joined', room: room.code, player: slot.id })
    welcome(client, room, 'player', slot.token, slot.id)
    broadcastRoom(room)
    if (lateJoin) {
      input(room, (s, now) => s.playerJoined(now, { id: slot.id, name: slot.name, connected: true }))
      attach(client, room)
    }
  }

  function handleResume(client: Client, message: Extract<ClientMessage, { t: 'resume' }>): void {
    const room = findRoom(client, message.code)
    if (!room) return
    if (message.token === room.hostToken) {
      if (room.hosts.size >= limits.maxHostConnectionsPerRoom) return fail(client, 'ROOM_FULL', 'Too many screens on this room.')
      bind(client, room, 'host', null)
      welcome(client, room, 'host', room.hostToken)
      broadcastRoom(room)
      attach(client, room)
      return
    }
    const slot = room.tokens.get(message.token)
    if (!slot) {
      windowFor(failureWindows, client.conn.remoteAddress).count++
      return fail(client, 'BAD_TOKEN', 'Could not rejoin. Join again with your name.')
    }
    const previous = slot.client
    if (previous) {
      // Same player on a new connection (page reload, network change): the old one is stale.
      previous.room = null
      previous.slot = null
      drop(previous, CLOSE.REPLACED, 'replaced by a newer connection')
    }
    bind(client, room, 'player', slot)
    welcome(client, room, 'player', slot.token, slot.id)
    broadcastRoom(room)
    if (slot.playing) input(room, (s, now) => s.playerConnection(now, slot.id, true))
    attach(client, room)
  }

  // -------------------------------------------------------------------------
  // Bound messages: lobby control and game actions
  // -------------------------------------------------------------------------

  function handleLobby(client: Client, room: Room, action: LobbyAction): void {
    if (client.role !== 'host' && !client.slot?.vip) return fail(client, 'NOT_ALLOWED', 'Only the first player can do that.')
    switch (action.a) {
      case 'selectGame':
        if (room.session) return fail(client, 'BAD_STATE', 'End the current game first.')
        if (!games.has(action.game)) return fail(client, 'UNKNOWN_GAME', 'Unknown game.')
        room.gameId = action.game
        broadcastRoom(room)
        return
      case 'start':
        startSession(client, room)
        return
      case 'end':
        endSession(room, 'ended from lobby control')
        return
      case 'kick': {
        const slot = room.players.get(action.player)
        if (!slot) return
        if (slot === client.slot) return fail(client, 'NOT_ALLOWED', 'You cannot remove yourself.')
        removePlayer(room, slot)
        return
      }
    }
  }

  function removePlayer(room: Room, slot: PlayerSlot): void {
    room.players.delete(slot.id)
    room.tokens.delete(slot.token)
    const kicked = slot.client
    if (kicked) {
      fail(kicked, 'KICKED', 'You were removed from the room.')
      kicked.room = null
      kicked.slot = null
      slot.client = null
      drop(kicked, CLOSE.KICKED, 'kicked')
    }
    const wasVip = slot.vip
    slot.vip = false
    if (wasVip) ensureVip(room)
    if (slot.playing) input(room, (s, now) => s.playerLeft(now, slot.id))
    if (room.session && room.session.currentPlayers.length === 0) endSession(room, 'no players left')
    else broadcastRoom(room)
  }

  function handleMessage(client: Client, text: string): void {
    if (client.gone) return
    const now = clock.now()
    client.lastSeen = now
    if (!allowMessage(client)) {
      if (now - client.lastRateError >= 1000) {
        client.lastRateError = now
        fail(client, 'RATE_LIMITED', 'Slow down.')
      }
      return
    }
    const message = parseClientMessage(text)
    if (!message) {
      if (++client.badMessages > limits.maxBadMessages) return drop(client, CLOSE.PROTOCOL_ERROR, 'too many malformed messages')
      return fail(client, 'BAD_MESSAGE', 'Malformed message.')
    }
    if (message.t === 'ping') return sendMessage(client, { t: 'pong', c: message.c, s: now })

    const room = client.room
    if (!room) {
      switch (message.t) {
        case 'create':
          if (versionOk(client, message.v)) handleCreate(client)
          return
        case 'join':
          if (versionOk(client, message.v)) handleJoin(client, message)
          return
        case 'resume':
          if (versionOk(client, message.v)) handleResume(client, message)
          return
        default:
          return fail(client, 'BAD_STATE', 'Join a room first.')
      }
    }
    switch (message.t) {
      case 'lobby':
        return handleLobby(client, room, message)
      case 'act': {
        const slot = client.slot
        // Actions that arrive between games, or from someone not in the game, are dropped silently:
        // a tap can legitimately race the end of a round.
        if (slot?.playing) input(room, (s, at) => s.act(at, slot.id, message.a, message.p))
        return
      }
      default:
        return fail(client, 'BAD_STATE', 'Already in a room.')
    }
  }

  // -------------------------------------------------------------------------
  // Connection lifecycle
  // -------------------------------------------------------------------------

  function handleClose(client: Client): void {
    if (client.gone) return
    client.gone = true
    client.queue = []
    clients.delete(client)
    backlogged.delete(client)
    const room = client.room
    client.room = null
    // During shutdown rooms are being torn down wholesale; no bookkeeping, no new timers.
    if (!room || closed) return
    if (client.role === 'host') {
      room.hosts.delete(client)
    } else if (client.slot && client.slot.client === client) {
      const slot = client.slot
      slot.client = null
      if (slot.playing) input(room, (s, now) => s.playerConnection(now, slot.id, false))
      if (slot.vip) scheduleVipHandover(room)
      if (rooms.has(room.code)) broadcastRoom(room)
    }
    if (!hasConnections(room)) room.emptySince = clock.now()
  }

  /** Closes a connection from our side and cleans up at once, without waiting for the transport to report it. */
  function drop(client: Client, code: number, reason: string): void {
    if (client.gone) return
    // Whatever is queued (usually the error explaining the close) goes out first.
    for (const frame of client.queue) client.conn.send(frameText(frame))
    client.queue = []
    try {
      client.conn.close(code, reason)
    } catch {
      /* transport already closed */
    }
    handleClose(client)
  }

  function sweep(): void {
    sweepTimer = null
    if (closed) return
    const now = clock.now()
    for (const client of clients) {
      if (!client.room && now - client.connectedAt >= limits.handshakeTimeoutMs) drop(client, CLOSE.HANDSHAKE_TIMEOUT, 'no handshake')
      else if (now - client.lastSeen >= limits.idleTimeoutMs) drop(client, CLOSE.IDLE, 'idle')
    }
    for (const room of rooms.values()) {
      if (room.emptySince !== null && now - room.emptySince >= limits.emptyRoomTtlMs) deleteRoom(room, 'empty')
      else if (now - room.createdAt >= limits.maxRoomAgeMs) deleteRoom(room, 'max age')
    }
    for (const map of [createWindows, failureWindows]) {
      for (const [address, window] of map) if (now - window.start >= RATE_WINDOW_MS) map.delete(address)
    }
    sweepTimer = clock.setTimeout(sweep, limits.sweepIntervalMs)
  }
  sweepTimer = clock.setTimeout(sweep, limits.sweepIntervalMs)

  return {
    connect(connection: Connection, info: ConnectionInfo): void {
      if (closed) {
        connection.close(CLOSE.SERVER_SHUTDOWN, 'server shutting down')
        return
      }
      const now = clock.now()
      const client: Client = {
        conn: connection,
        origin: info.origin,
        connectedAt: now,
        room: null,
        role: null,
        slot: null,
        tokens: limits.messageBurst,
        tokensAt: now,
        lastSeen: now,
        lastRateError: -Infinity,
        badMessages: 0,
        queue: [],
        gone: false,
      }
      clients.add(client)
      connection.onMessage((text) => {
        try {
          handleMessage(client, text)
        } catch (error) {
          log({ level: 'error', msg: 'message handler failed', room: client.room?.code, error: String(error) })
        }
      })
      connection.onClose(() => handleClose(client))
    },

    stats(): RoomServerStats {
      let players = 0
      let playing = 0
      for (const room of rooms.values()) {
        players += room.players.size
        if (room.session) playing++
      }
      return { rooms: rooms.size, connections: clients.size, players, playing }
    },

    close(): void {
      if (closed) return
      closed = true
      if (sweepTimer !== null) clock.clearTimeout(sweepTimer)
      if (flushTimer !== null) clock.clearTimeout(flushTimer)
      for (const room of rooms.values()) {
        if (room.wake !== null) clock.clearTimeout(room.wake)
        if (room.vipTimer !== null) clock.clearTimeout(room.vipTimer)
        room.wake = null
        room.vipTimer = null
        room.session = null
      }
      for (const client of clients) drop(client, CLOSE.SERVER_SHUTDOWN, 'server shutting down')
      rooms.clear()
    },
  }
}
