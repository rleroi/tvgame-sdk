import { encode, parseServerMessage } from '@tvgame/protocol'
import type { ClientMessage, ServerMessage } from '@tvgame/protocol'
import type { Clock, Connection, RoomServer } from './types.ts'

/** A clock that only moves when told to. Timers fire in due order during `advance`. */
export interface ManualClock extends Clock {
  advance(ms: number): void
  /** Number of timers waiting. */
  readonly pending: number
}

export function createManualClock(start = 1_700_000_000_000): ManualClock {
  let now = start
  let nextId = 1
  const timers = new Map<number, { at: number; callback: () => void }>()
  return {
    now: () => now,
    setTimeout(callback, ms) {
      const id = nextId++
      timers.set(id, { at: now + Math.max(0, ms), callback })
      return id
    },
    clearTimeout(handle) {
      timers.delete(handle as number)
    },
    advance(ms) {
      const target = now + ms
      for (;;) {
        let dueId: number | null = null
        let dueAt = Infinity
        for (const [id, timer] of timers) {
          if (timer.at <= target && timer.at < dueAt) {
            dueId = id
            dueAt = timer.at
          }
        }
        if (dueId === null) break
        const timer = timers.get(dueId)!
        timers.delete(dueId)
        now = Math.max(now, timer.at)
        timer.callback()
      }
      now = target
    },
    get pending() {
      return timers.size
    },
  }
}

/** The client end of an in-memory connection to a room server. Delivery is synchronous. */
export interface TestSocket {
  send(message: ClientMessage | string): void
  /** Every frame received so far, parsed. */
  readonly received: ServerMessage[]
  /** Returns and clears the frames received since the last call. */
  take(): ServerMessage[]
  /** Latest received frame of a type, or undefined. */
  last<T extends ServerMessage['t']>(type: T): Extract<ServerMessage, { t: T }> | undefined
  close(): void
  /** Set when the server closed the connection. */
  closed: { code: number | undefined; reason: string | undefined } | null
  /** Simulates unsent bytes piling up, to exercise backpressure. */
  bufferedAmount: number
}

export function connectTestSocket(server: RoomServer, options: { origin?: string; address?: string } = {}): TestSocket {
  let onMessage: (text: string) => void = () => {}
  let onClose: () => void = () => {}
  let open = true
  let taken = 0

  const socket: TestSocket = {
    received: [],
    closed: null,
    bufferedAmount: 0,
    send(message) {
      if (open) onMessage(typeof message === 'string' ? message : encode(message))
    },
    take() {
      const fresh = socket.received.slice(taken)
      taken = socket.received.length
      return fresh
    },
    last(type) {
      for (let i = socket.received.length - 1; i >= 0; i--) {
        const message = socket.received[i]!
        if (message.t === type) return message as Extract<ServerMessage, { t: typeof type }>
      }
      return undefined
    },
    close() {
      if (!open) return
      open = false
      onClose()
    },
  }

  const connection: Connection = {
    send(text) {
      if (!open) return
      const message = parseServerMessage(text)
      if (message) socket.received.push(message)
    },
    close(code, reason) {
      if (!open) return
      open = false
      socket.closed = { code, reason }
    },
    get bufferedAmount() {
      return socket.bufferedAmount
    },
    remoteAddress: options.address ?? '10.0.0.1',
    onMessage(handler) {
      onMessage = handler
    },
    onClose(handler) {
      onClose = handler
    },
  }
  server.connect(connection, { origin: options.origin ?? 'http://tv.test' })
  return socket
}

/** Minimal WebSocket surface, matching what `@tvgame/client` needs from a WebSocket implementation. */
export interface MemoryWebSocket {
  readonly readyState: number
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: ((event: { code: number; reason: string }) => void) | null
  onerror: (() => void) | null
  send(data: string): void
  close(code?: number, reason?: string): void
}

export interface MemoryNetwork {
  /** Pass as the `WebSocket` option of `@tvgame/client`'s connect(). */
  WebSocket: new (url: string) => MemoryWebSocket
  /** While true, new connections fail. Combine with dropAll() to simulate a dead network. */
  offline: boolean
  /** While true, open connections carry nothing in either direction but do not close: a zombie link. */
  frozen: boolean
  /** Every socket opened so far, newest last. */
  readonly sockets: MemoryWebSocket[]
  /** Cuts all open connections without the server having closed them. */
  dropAll(): void
}

/**
 * An in-memory network between `@tvgame/client` and a room server. Opening and closing are
 * asynchronous through the given clock, like a real socket; frames are delivered synchronously.
 */
export function createMemoryNetwork(server: RoomServer, clock: Clock, options: { origin?: string } = {}): MemoryNetwork {
  const live = new Set<{ cut(): void }>()

  const network: MemoryNetwork = {
    offline: false,
    frozen: false,
    sockets: [],
    dropAll() {
      for (const socket of live) socket.cut()
    },
    WebSocket: class implements MemoryWebSocket {
      readyState = 0
      onopen: (() => void) | null = null
      onmessage: ((event: { data: unknown }) => void) | null = null
      onclose: ((event: { code: number; reason: string }) => void) | null = null
      onerror: (() => void) | null = null
      private toServer: (text: string) => void = () => {}
      private serverClosed: () => void = () => {}

      constructor(_url: string) {
        network.sockets.push(this)
        clock.setTimeout(() => {
          if (this.readyState !== 0) return
          if (network.offline) {
            this.onerror?.()
            this.finish(1006, '')
            return
          }
          this.readyState = 1
          live.add(this)
          const connection: Connection = {
            send: (text) => {
              if (this.readyState === 1 && !network.frozen) this.onmessage?.({ data: text })
            },
            close: (code, reason) => {
              clock.setTimeout(() => this.finish(code ?? 1000, reason ?? ''), 0)
            },
            bufferedAmount: 0,
            remoteAddress: '10.0.0.2',
            onMessage: (handler) => {
              this.toServer = handler
            },
            onClose: (handler) => {
              this.serverClosed = handler
            },
          }
          server.connect(connection, { origin: options.origin ?? 'http://tv.test' })
          this.onopen?.()
        }, 0)
      }

      send(data: string): void {
        if (this.readyState !== 1) throw new Error('socket is not open')
        if (!network.frozen) this.toServer(data)
      }

      close(code?: number, reason?: string): void {
        if (this.readyState >= 2) return
        const wasOpen = this.readyState === 1
        this.readyState = 2
        if (wasOpen) this.serverClosed()
        clock.setTimeout(() => this.finish(code ?? 1000, reason ?? ''), 0)
      }

      /** Network failure: both ends see the connection end. */
      cut(): void {
        if (this.readyState !== 1) return
        this.serverClosed()
        this.finish(1006, '')
      }

      private finish(code: number, reason: string): void {
        if (this.readyState === 3) return
        this.readyState = 3
        live.delete(this)
        this.onclose?.({ code, reason })
      }
    },
  }
  return network
}
