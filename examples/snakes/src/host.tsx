import type { HostGame } from '@tvgame/client'
import { preactGame, useCountdown } from '@tvgame/ui'
import type { GameProps } from '@tvgame/ui'
import type { JSX } from 'preact'
import { useEffect, useRef } from 'preact/hooks'
import { GRID_H, GRID_W, SNAKE_COLORS } from './contract.ts'
import type { SnakesContract, SnakesHostView } from './contract.ts'

/** Canvas pixels per cell. 48 x 24 cells give a 1728 x 864 backing store: the safe area of a 1080p TV, one to one. */
const CELL = 36
const BOARD = '#171d36'
const FOOD = '#ffcc33'

function colorOf(n: number): string {
  return SNAKE_COLORS[(n - 1) % SNAKE_COLORS.length] ?? SNAKE_COLORS[0]
}

/** Redraws the whole board. A few hundred rectangles, seven times a second: cheap even on an old TV. */
function draw(canvas: HTMLCanvasElement, view: SnakesHostView): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.fillStyle = BOARD
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  ctx.fillStyle = FOOD
  for (let i = 0; i + 1 < view.food.length; i += 2) {
    ctx.beginPath()
    ctx.arc(view.food[i]! * CELL + CELL / 2, view.food[i + 1]! * CELL + CELL / 2, CELL * 0.3, 0, Math.PI * 2)
    ctx.fill()
  }

  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `bold ${Math.round(CELL * 0.72)}px Arial, sans-serif`
  for (const snake of view.snakes) {
    const cells = snake.cells
    if (cells.length < 2) continue
    ctx.fillStyle = colorOf(snake.n)
    // Body cells are drawn slightly inset, so a snake reads as segments and two snakes side by side stay apart.
    for (let i = 2; i + 1 < cells.length; i += 2) ctx.fillRect(cells[i]! * CELL + 2, cells[i + 1]! * CELL + 2, CELL - 4, CELL - 4)
    // The head is a full cell with the snake's number on it.
    ctx.fillRect(cells[0]! * CELL, cells[1]! * CELL, CELL, CELL)
    ctx.fillStyle = '#0f1220'
    ctx.fillText(String(snake.n), cells[0]! * CELL + CELL / 2, cells[1]! * CELL + CELL / 2 + 1)
  }
}

function overlayText(view: SnakesHostView, seconds: number): string | null {
  if (view.phase === 'countdown') return seconds > 0 ? String(seconds) : 'Go'
  if (view.phase === 'roundOver') return view.winner ? `${view.winner} wins the round` : 'Round over'
  return null
}

function SnakesHost({ game, view }: GameProps<SnakesContract, 'host'>): JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  const seconds = useCountdown(game, view.phase === 'countdown' ? view.startsAt : null)

  useEffect(() => {
    if (canvas.current) draw(canvas.current, view)
  }, [view])

  if (view.phase === 'final') {
    const ranked = view.snakes.slice().sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    return (
      <div class="snk">
        <div class="snk-title">Final scores</div>
        <ol class="snk-final">
          {ranked.map((snake) => (
            <li key={snake.id} class="snk-final-row">
              <span class="snk-dot" style={{ background: colorOf(snake.n) }}>
                {snake.n}
              </span>
              <span class="snk-final-name">{snake.name}</span>
              <span class="snk-final-score">{snake.score}</span>
            </li>
          ))}
        </ol>
      </div>
    )
  }

  const overlay = overlayText(view, seconds)
  return (
    <div class="snk">
      <div class="snk-top">
        <span class="snk-round">
          Round {view.round} of {view.rounds}
        </span>
        {view.snakes.map((snake) => (
          <span key={snake.id} class={`snk-chip${snake.alive ? '' : ' snk-chip-out'}`}>
            <span class="snk-dot" style={{ background: colorOf(snake.n) }}>
              {snake.n}
            </span>
            <span class="snk-chip-name">{snake.name}</span>
            <span class="snk-chip-score">{snake.score}</span>
          </span>
        ))}
      </div>
      <div class="snk-board">
        <canvas ref={canvas} class="snk-canvas" width={GRID_W * CELL} height={GRID_H * CELL} data-testid="snakes-canvas" />
        {overlay !== null && (
          <div class="snk-overlay" data-testid="snakes-overlay">
            {overlay}
          </div>
        )}
      </div>
    </div>
  )
}

export const host: HostGame<SnakesContract> = preactGame(SnakesHost)
