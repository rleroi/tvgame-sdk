import type { ControllerGame } from '@tvgame/client'
import { preactGame, useCountdown } from '@tvgame/ui'
import type { GameProps } from '@tvgame/ui'
import type { JSX } from 'preact'
import { useEffect, useRef } from 'preact/hooks'
import { DOWN, LEFT, RIGHT, SNAKE_COLORS, UP } from './contract.ts'
import type { Direction, SnakesContract, SnakesPlayerView } from './contract.ts'

/** A finger must travel this far, in CSS pixels, to count as a swipe. */
const SWIPE_MIN = 24
const KEYS: Record<string, Direction> = { ArrowUp: UP, ArrowRight: RIGHT, ArrowDown: DOWN, ArrowLeft: LEFT }

function ordinal(n: number): string {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${n}th`
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
}

function statusOf(view: SnakesPlayerView, seconds: number): string {
  if (view.phase === 'final') return `${ordinal(view.rank)} of ${view.of}, ${view.score} points`
  if (!view.onBoard) return 'You join in the next round'
  if (view.phase === 'countdown') return seconds > 0 ? `Starts in ${seconds}` : 'Go'
  if (view.phase === 'roundOver') return view.alive ? 'You won the round' : 'Round over'
  return view.alive ? `Length ${view.length}, ${view.score} points` : 'Crashed. Next round soon'
}

function Arrow(props: { dir: Direction; label: string; glyph: string; area: string; disabled: boolean; onTurn: (dir: Direction) => void }): JSX.Element {
  // Turn on touch-down, not on release: a snake game is lost in the time a finger takes to lift.
  // The click that follows the same touch is skipped; a click without one (keyboard, switch access) still turns.
  const handledDown = useRef(false)
  return (
    <button
      type="button"
      class="snkc-arrow"
      style={{ gridArea: props.area }}
      aria-label={props.label}
      disabled={props.disabled}
      onPointerDown={(event) => {
        event.preventDefault()
        handledDown.current = true
        props.onTurn(props.dir)
      }}
      onClick={() => {
        if (!handledDown.current) props.onTurn(props.dir)
        handledDown.current = false
      }}
    >
      <span aria-hidden="true">{props.glyph}</span>
    </button>
  )
}

function SnakesController({ game, view }: GameProps<SnakesContract, 'player'>): JSX.Element {
  const seconds = useCountdown(game, view.phase === 'countdown' ? view.startsAt : null)
  const swipeFrom = useRef<{ x: number; y: number } | null>(null)
  const turn = (dir: Direction): void => void game.act('turn', { dir })

  // Arrow keys, for playing from a laptop.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const dir = KEYS[event.key]
      if (dir === undefined) return
      event.preventDefault()
      game.act('turn', { dir })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [game])

  // Buzz when this player's snake crashes, where the phone supports it.
  useEffect(
    () =>
      game.onEvent('crash', (crash) => {
        if (crash.n === view.n && typeof navigator.vibrate === 'function') navigator.vibrate(150)
      }),
    [game, view.n],
  )

  const playing = view.onBoard && view.alive && (view.phase === 'running' || view.phase === 'countdown')
  const color = SNAKE_COLORS[(view.n - 1) % SNAKE_COLORS.length] ?? SNAKE_COLORS[0]

  return (
    <div
      class="snkc"
      onPointerDown={(event) => {
        swipeFrom.current = { x: event.clientX, y: event.clientY }
      }}
      onPointerUp={(event) => {
        const from = swipeFrom.current
        swipeFrom.current = null
        if (!from || !playing) return
        const dx = event.clientX - from.x
        const dy = event.clientY - from.y
        if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_MIN) return
        turn(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? RIGHT : LEFT) : dy > 0 ? DOWN : UP)
      }}
      onPointerCancel={() => {
        swipeFrom.current = null
      }}
    >
      <div class="snkc-who">
        {view.n > 0 && (
          <span class="snkc-dot" style={{ background: color }}>
            {view.n}
          </span>
        )}
        <span>{view.n > 0 ? `You are snake ${view.n}` : 'Watching'}</span>
      </div>
      <p class="snkc-status" role="status" data-testid="snakes-status">
        {statusOf(view, seconds)}
      </p>
      <div class="snkc-pad" role="group" aria-label="Direction">
        <Arrow dir={UP} label="Up" glyph="▲" area="up" disabled={!playing} onTurn={turn} />
        <Arrow dir={LEFT} label="Left" glyph="◀" area="left" disabled={!playing} onTurn={turn} />
        <Arrow dir={RIGHT} label="Right" glyph="▶" area="right" disabled={!playing} onTurn={turn} />
        <Arrow dir={DOWN} label="Down" glyph="▼" area="down" disabled={!playing} onTurn={turn} />
      </div>
      <p class="snkc-tip">Tap an arrow or swipe. Directions are as seen on the TV.</p>
    </div>
  )
}

export const controller: ControllerGame<SnakesContract> = preactGame(SnakesController)
