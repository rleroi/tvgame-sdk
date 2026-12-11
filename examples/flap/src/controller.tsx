import type { ControllerGame } from '@tvgame/client'
import { preactGame, useCountdown } from '@tvgame/ui'
import type { GameProps } from '@tvgame/ui'
import type { JSX } from 'preact'
import { useEffect } from 'preact/hooks'
import { BIRD_COLORS } from './contract.ts'
import type { FlapContract, FlapPlayerView } from './contract.ts'

function ordinal(n: number): string {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${n}th`
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
}

function statusOf(view: FlapPlayerView, seconds: number): string {
  if (view.phase === 'final') return `${ordinal(view.rank)} of ${view.of}, ${view.score} m`
  if (!view.onBoard) return 'You join in the next round'
  if (view.phase === 'countdown') return seconds > 0 ? `Starts in ${seconds}` : 'Go'
  if (view.phase === 'roundOver') return `You flew ${view.flown ?? 0} m. Total ${view.score} m`
  return view.alive ? 'Fly as far as you can' : `Crashed after ${view.flown ?? 0} m`
}

function FlapController({ game, view }: GameProps<FlapContract, 'player'>): JSX.Element {
  const seconds = useCountdown(game, view.phase === 'countdown' ? view.startsAt : null)
  const playing = view.onBoard && view.alive && view.phase === 'running'
  const flap = (): void => void game.act('flap')

  // Space or arrow up, for playing from a laptop. The button itself must not also react to the key, or one press would count twice.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== ' ' && event.key !== 'ArrowUp') return
      event.preventDefault()
      if (!event.repeat) game.act('flap')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [game])

  // Buzz when this player's bird crashes, where the phone supports it.
  useEffect(
    () =>
      game.onEvent('crash', (crash) => {
        if (crash.n === view.n && typeof navigator.vibrate === 'function') navigator.vibrate(150)
      }),
    [game, view.n],
  )

  const color = BIRD_COLORS[(view.n - 1) % BIRD_COLORS.length] ?? BIRD_COLORS[0]

  return (
    <div class="flpc">
      <div class="flpc-who">
        {view.n > 0 && <span class="flpc-dot" style={{ background: color }} />}
        <span>{view.n > 0 ? 'This is your colour' : 'Watching'}</span>
      </div>
      <p class="flpc-status" role="status" data-testid="flap-status">
        {statusOf(view, seconds)}
      </p>
      <button
        type="button"
        class="flpc-button"
        style={playing ? { background: color } : undefined}
        disabled={!playing}
        // Jump on touch-down. Waiting for the finger to lift, as a click does, would make the bird feel heavy.
        onPointerDown={(event) => {
          event.preventDefault()
          flap()
        }}
        // A click with detail 0 came from switch access or a screen reader, so no pointer press went before it.
        onClick={(event) => {
          if (event.detail === 0) flap()
        }}
        // Space and Enter are handled by the window listener or not at all; they must not also click the button.
        onKeyDown={(event) => {
          if (event.key === ' ' || event.key === 'Enter') event.preventDefault()
        }}
        onKeyUp={(event) => {
          if (event.key === ' ') event.preventDefault()
        }}
      >
        Flap
      </button>
      <p class="flpc-tip">Tap to jump. Every metre counts, over three rounds.</p>
    </div>
  )
}

export const controller: ControllerGame<FlapContract> = preactGame(FlapController)
