/**
 * Minimal typed event emitter. `EventTarget` cannot be constructed on older TV engines
 * (before Chromium 64), so the client does not rely on it.
 */
export type Listener<Args extends unknown[]> = (...args: Args) => void

/** Event name to listener argument tuple. */
export type EventMap = Record<string, any[]>

export class Emitter<Events extends EventMap> {
  private readonly listeners: { [E in keyof Events]?: Listener<Events[E]>[] } = {}

  /** Subscribes and returns a function that unsubscribes. */
  on<E extends keyof Events>(event: E, listener: Listener<Events[E]>): () => void {
    const list = this.listeners[event] ?? (this.listeners[event] = [])
    list.push(listener)
    return () => {
      const index = list.indexOf(listener)
      if (index >= 0) list.splice(index, 1)
    }
  }

  emit<E extends keyof Events>(event: E, ...args: Events[E]): void {
    const list = this.listeners[event]
    if (!list) return
    // Copy: a listener may unsubscribe itself or others while being called.
    for (const listener of list.slice()) {
      try {
        listener(...args)
      } catch (error) {
        // One broken listener must not stop message handling for the others.
        setTimeout(() => {
          throw error
        }, 0)
      }
    }
  }

  clear(): void {
    for (const key of Object.keys(this.listeners)) delete this.listeners[key as keyof Events]
  }
}
