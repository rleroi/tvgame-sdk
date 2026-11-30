/**
 * Wire protocol between tvgame clients (TV host, phone controllers) and the room server.
 *
 * Plain JSON text frames. Every frame is an object with a `t` (type) field.
 * The human-readable spec lives in PROTOCOL.md at the repository root.
 */

/** Version this build speaks. */
export const PROTOCOL_VERSION = 1

/** Versions the server accepts: the current one and the previous one, because store-installed TV apps lag. */
export const SUPPORTED_VERSIONS: readonly number[] = [1]

/** Letters used in room codes. Consonants only, so codes never spell words; no look-alikes. */
export const ROOM_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ'
export const ROOM_CODE_LENGTH = 4

export const MAX_NAME_LENGTH = 16
export const MAX_ACTION_NAME_LENGTH = 32
export const MAX_TOKEN_LENGTH = 64
export const MAX_GAME_ID_LENGTH = 32
/** Largest frame a client may send, in UTF-16 code units. Transports should enforce the same limit in bytes. */
export const MAX_CLIENT_FRAME = 16 * 1024

export type Role = 'host' | 'player'
export type RoomPhase = 'lobby' | 'playing'

export interface PlayerInfo {
  id: string
  name: string
  connected: boolean
  /** The VIP drives the lobby: picks the game, starts and ends it. */
  vip: boolean
  /** False for a player who joined mid-game into a game that does not allow late joins. */
  playing: boolean
}

export interface GameInfo {
  id: string
  name: string
  minPlayers: number
  maxPlayers: number
}

export interface JoinInfo {
  /** URL a phone opens to join this room. */
  url: string
  /** QR code for `url`: one string per row, '1' = dark module. Empty when the server has no QR encoder. */
  qr: string[]
}

export type ErrorCode =
  | 'BAD_MESSAGE'
  | 'BAD_VERSION'
  | 'BAD_STATE'
  | 'BAD_TOKEN'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'NAME_TAKEN'
  | 'NAME_INVALID'
  | 'NOT_ALLOWED'
  | 'UNKNOWN_GAME'
  | 'PLAYER_COUNT'
  | 'RATE_LIMITED'
  | 'SERVER_FULL'
  | 'KICKED'
  | 'ROOM_CLOSED'

// ---------------------------------------------------------------------------
// Client to server
// ---------------------------------------------------------------------------

export type LobbyAction =
  | { a: 'selectGame'; game: string }
  | { a: 'start' }
  | { a: 'end' }
  | { a: 'kick'; player: string }

export type ClientMessage =
  /** Host: open a new room. */
  | { t: 'create'; v: number }
  /** Player: join a room by code. */
  | { t: 'join'; v: number; code: string; name: string }
  /** Either role: reattach to a room after a reconnect or page reload. */
  | { t: 'resume'; v: number; code: string; token: string }
  /** Room control. Allowed for host connections and for the VIP player. */
  | ({ t: 'lobby' } & LobbyAction)
  /** Game action from a player. `p` is validated by the game, never trusted. */
  | { t: 'act'; a: string; p?: unknown }
  /** Liveness and clock sync. `c` is the client clock in ms. */
  | { t: 'ping'; c: number }

// ---------------------------------------------------------------------------
// Server to client
// ---------------------------------------------------------------------------

export type ServerMessage =
  /** Reply to create, join and resume. `token` must be stored for a later resume. */
  | {
      t: 'welcome'
      v: number
      role: Role
      code: string
      token: string
      /** Present for players. */
      playerId?: string
      join: JoinInfo
      games: GameInfo[]
      /** Server clock in ms. */
      s: number
    }
  /** Room state. Sent on every change. */
  | { t: 'room'; code: string; phase: RoomPhase; game: string | null; players: PlayerInfo[] }
  /** Full snapshot of this client's view of the running game. */
  | { t: 'view'; g: string; s: number; d: unknown }
  /** Transient game event. Lossy: never replayed after a reconnect. */
  | { t: 'evt'; g: string; e: string; d: unknown }
  /** Items appended to a game stream. `r: 1` means: drop what you had first. Replayed in full on (re)attach. */
  | { t: 'stream'; g: string; n: string; r?: 1; d: unknown[] }
  | { t: 'pong'; c: number; s: number }
  | { t: 'err'; code: ErrorCode; msg: string }

// ---------------------------------------------------------------------------
// Codecs
// ---------------------------------------------------------------------------

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Parses and validates a frame sent by a client. Returns null for anything malformed.
 * Game action payloads (`act.p`) are passed through untouched; the game validates them.
 */
export function parseClientMessage(text: string): ClientMessage | null {
  if (text.length > MAX_CLIENT_FRAME) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isObject(raw)) return null
  switch (raw.t) {
    case 'create':
      return isFiniteNumber(raw.v) ? { t: 'create', v: raw.v } : null
    case 'join':
      return isFiniteNumber(raw.v) && isString(raw.code, 16) && isString(raw.name, 256)
        ? { t: 'join', v: raw.v, code: raw.code, name: raw.name }
        : null
    case 'resume':
      return isFiniteNumber(raw.v) && isString(raw.code, 16) && isString(raw.token, MAX_TOKEN_LENGTH)
        ? { t: 'resume', v: raw.v, code: raw.code, token: raw.token }
        : null
    case 'lobby':
      switch (raw.a) {
        case 'selectGame':
          return isString(raw.game, MAX_GAME_ID_LENGTH) ? { t: 'lobby', a: 'selectGame', game: raw.game } : null
        case 'start':
          return { t: 'lobby', a: 'start' }
        case 'end':
          return { t: 'lobby', a: 'end' }
        case 'kick':
          return isString(raw.player, 32) ? { t: 'lobby', a: 'kick', player: raw.player } : null
        default:
          return null
      }
    case 'act':
      return isString(raw.a, MAX_ACTION_NAME_LENGTH) && raw.a.length > 0 ? { t: 'act', a: raw.a, p: raw.p } : null
    case 'ping':
      return isFiniteNumber(raw.c) ? { t: 'ping', c: raw.c } : null
    default:
      return null
  }
}

/** Parses a frame sent by the server. Returns null if it is not a JSON object with a string `t`. */
export function parseServerMessage(text: string): ServerMessage | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isObject(raw) || typeof raw.t !== 'string') return null
  // The server is trusted by its own clients; shape is not re-validated field by field.
  return raw as unknown as ServerMessage
}

export function encode(message: ClientMessage | ServerMessage): string {
  return JSON.stringify(message)
}

/**
 * Builds a `view` frame around an already serialised view, so one stringify of the view
 * serves change detection and every recipient.
 */
export function encodeView(game: string, serverTime: number, viewJson: string): string {
  return `{"t":"view","g":${JSON.stringify(game)},"s":${serverTime},"d":${viewJson}}`
}

/** Upper-cases and strips anything that is not a room code letter. Returns null if the result is not a valid code. */
export function normalizeRoomCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[^A-Z]/g, '')
  if (code.length !== ROOM_CODE_LENGTH) return null
  for (const ch of code) if (!ROOM_CODE_ALPHABET.includes(ch)) return null
  return code
}

/**
 * Cleans a player name: removes control and invisible formatting characters, collapses whitespace,
 * trims and cuts to MAX_NAME_LENGTH code points. Returns null if nothing printable is left.
 */
export function sanitizeName(input: string): string | null {
  const cleaned = input
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  const cut = Array.from(cleaned).slice(0, MAX_NAME_LENGTH).join('').trim()
  return cut.length > 0 ? cut : null
}
