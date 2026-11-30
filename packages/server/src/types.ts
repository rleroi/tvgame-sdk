import type { AnyGame } from '@tvgame/game'

/**
 * One client connection, as the room server sees it. The server core never touches sockets;
 * a transport adapter (Node `ws`, an in-memory pair for tests, ...) implements this.
 */
export interface Connection {
  /** Sends one text frame. Must not throw if the connection is already closed. */
  send(text: string): void
  close(code?: number, reason?: string): void
  /** Bytes accepted by send() but not yet written to the network. Used for backpressure. */
  readonly bufferedAmount: number
  /** Client address, used for per-address rate limits. */
  readonly remoteAddress: string
  onMessage(handler: (text: string) => void): void
  onClose(handler: () => void): void
}

export interface ConnectionInfo {
  /** Public origin the client reached the server on, for example `https://play.example.com`. Used in join URLs. */
  origin: string
}

export interface Clock {
  now(): number
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface Limits {
  maxRooms: number
  maxPlayersPerRoom: number
  /** Screens showing the same room (TV plus, say, a second monitor). */
  maxHostConnectionsPerRoom: number
  /** Sustained messages per second allowed per connection. */
  messagesPerSecond: number
  messageBurst: number
  /** Malformed frames tolerated before the connection is closed. */
  maxBadMessages: number
  roomCreatesPerMinutePerAddress: number
  /** Failed joins and resumes per minute per address. Blocks room-code guessing. */
  joinFailuresPerMinutePerAddress: number
  /** A connection must create, join or resume within this time. */
  handshakeTimeoutMs: number
  /** A connection that sends nothing for this long is closed. Clients ping every 10 s. */
  idleTimeoutMs: number
  /** A room with no connections is deleted after this long. */
  emptyRoomTtlMs: number
  maxRoomAgeMs: number
  /** If the VIP stays offline this long, another connected player becomes VIP. */
  vipHandoverMs: number
  /** When a connection has more than this buffered, frames are queued and coalesced instead of sent. */
  highWaterBytes: number
  /** Queue length at which a slow connection is closed; it can resume and get a fresh snapshot. */
  maxQueuedFrames: number
  sweepIntervalMs: number
}

export const DEFAULT_LIMITS: Limits = {
  maxRooms: 2000,
  maxPlayersPerRoom: 16,
  maxHostConnectionsPerRoom: 4,
  messagesPerSecond: 30,
  messageBurst: 60,
  maxBadMessages: 10,
  roomCreatesPerMinutePerAddress: 12,
  joinFailuresPerMinutePerAddress: 20,
  handshakeTimeoutMs: 10_000,
  idleTimeoutMs: 30_000,
  emptyRoomTtlMs: 10 * 60_000,
  maxRoomAgeMs: 3 * 60 * 60_000,
  vipHandoverMs: 20_000,
  highWaterBytes: 256 * 1024,
  maxQueuedFrames: 200,
  sweepIntervalMs: 5_000,
}

export interface LogEntry {
  level: 'debug' | 'info' | 'warn' | 'error'
  msg: string
  room?: string
  [key: string]: unknown
}

export interface RoomServerOptions {
  games: readonly AnyGame[]
  limits?: Partial<Limits>
  clock?: Clock
  /** Source of randomness for room codes, tokens and game seeds. Defaults to `crypto.getRandomValues`. */
  randomBytes?: (length: number) => Uint8Array
  /** Builds the URL a phone opens to join. Default: `${origin}/j/${code}`. */
  joinUrl?: (code: string, origin: string) => string
  /** QR encoder: text to rows of '0'/'1'. Defaults to a built-in encoder. Pass `null` to send no QR. */
  qr?: ((text: string) => string[]) | null
  log?: (entry: LogEntry) => void
}

export interface RoomServerStats {
  rooms: number
  connections: number
  players: number
  playing: number
}

export interface RoomServer {
  /** Hands a new client connection to the server. */
  connect(connection: Connection, info: ConnectionInfo): void
  stats(): RoomServerStats
  /** Closes every connection and stops all timers. */
  close(): void
}

/** WebSocket close codes used by the room server (private-use range). */
export const CLOSE = {
  HANDSHAKE_TIMEOUT: 4000,
  REPLACED: 4001,
  IDLE: 4002,
  KICKED: 4003,
  ROOM_CLOSED: 4004,
  PROTOCOL_ERROR: 4005,
  SLOW_CONSUMER: 4008,
  SERVER_SHUTDOWN: 4009,
} as const
