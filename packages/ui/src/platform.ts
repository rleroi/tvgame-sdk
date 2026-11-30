import type { StorageLike } from '@tvgame/client'

/**
 * Everything that differs between devices a host screen runs on. The browser implementation
 * ships here; packaged TV apps (Tizen, webOS, Android TV) supply their own.
 */
export interface Platform {
  readonly name: string
  /** Keep the screen from sleeping or showing a screensaver while `on` is true. */
  keepAwake(on: boolean): void
  /** Leave the app. A no-op in a plain browser. */
  exit(): void
  /** Key codes that mean "back" on this device's remote. */
  readonly backKeys: readonly number[]
  /** Where session tokens live. `null` keeps them in memory only. */
  readonly storage: StorageLike | null
}

interface WakeLockSentinelLike {
  release(): Promise<void>
}

function safeStorage(): StorageLike | null {
  try {
    localStorage.setItem('tvgame:probe', '1')
    localStorage.removeItem('tvgame:probe')
    return localStorage
  } catch {
    return null
  }
}

/**
 * Platform for a page in a browser: laptop on HDMI, phone, TV browser, or a WebView.
 *
 * Keep-awake uses the Screen Wake Lock API where it exists (current browsers, on https or localhost).
 * Older TV browsers do not have it, and nothing a page can do replaces it there: on an LG TV (webOS 6)
 * the screensaver started about two minutes after the last remote key press whatever the page did,
 * including playing video. On those TVs the host screen has to run as a packaged app; see apps/webos.
 */
export function browserPlatform(): Platform {
  let wanted = false
  let sentinel: WakeLockSentinelLike | null = null

  const requestWakeLock = (): void => {
    const wakeLock = (navigator as { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> } }).wakeLock
    if (!wanted || sentinel || !wakeLock || document.hidden) return
    wakeLock.request('screen').then(
      (lock) => {
        if (wanted) sentinel = lock
        else void lock.release()
      },
      () => {
        /* refused (insecure page, battery saver): nothing more we can do with this API */
      },
    )
  }

  // The system drops a wake lock whenever the page is hidden; take it again when it is back.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      sentinel = null
      return
    }
    requestWakeLock()
  })

  return {
    name: 'browser',
    keepAwake(on) {
      wanted = on
      if (on) {
        requestWakeLock()
        return
      }
      if (sentinel) void sentinel.release().catch(() => {})
      sentinel = null
    },
    exit() {},
    // 461 = webOS Back, 10009 = Tizen Back, 27 = Escape, 8 = Backspace (some set-top remotes).
    backKeys: [461, 10009, 27, 8],
    storage: safeStorage(),
  }
}
