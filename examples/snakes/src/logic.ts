import { defineGame, v } from '@tvgame/game'
import type { GameContext, Player } from '@tvgame/game'
import { DOWN, GRID_H, GRID_W, LEFT, MAX_SNAKES, RIGHT, UP } from './contract.ts'
import type { Direction, SnakeInfo, SnakesContract, SnakesPhase } from './contract.ts'

export const ROUNDS = 3
export const COUNTDOWN_MS = 3_000
export const ROUND_OVER_MS = 5_000
export const FINAL_MS = 30_000
/** Time between moves. The game speeds up from the first value to the second. */
export const TICK_START_MS = 140
export const TICK_MIN_MS = 90
export const START_LENGTH = 4
export const GROW_PER_FOOD = 2
export const FOOD_POINTS = 10
export const WIN_BONUS = 50
const MAX_FOOD = 40
/** At most this many direction changes wait per snake, so two quick taps make a U-turn over two moves. */
const MAX_QUEUED_TURNS = 2

const DX = [0, 1, 0, -1]
const DY = [-1, 0, 1, 0]

/** Start cell and heading per marker number. Every snake gets its own row, so nobody starts on a collision course. */
const SPAWNS: readonly (readonly [x: number, y: number, dir: Direction])[] = [
  [8, 10, RIGHT],
  [39, 13, LEFT],
  [8, 16, RIGHT],
  [39, 7, LEFT],
  [8, 4, RIGHT],
  [39, 19, LEFT],
  [8, 22, RIGHT],
  [39, 1, LEFT],
]

interface Snake {
  id: string
  n: number
  /** x0, y0, x1, y1, ... head first. */
  cells: number[]
  dir: Direction
  /** Direction changes waiting to be applied, one per move. */
  queue: Direction[]
  alive: boolean
  /** Moves for which the tail still stays in place. */
  grow: number
}

export interface SnakesState {
  phase: SnakesPhase
  round: number
  startsAt: number
  /** Moves made in the current round. */
  ticks: number
  snakes: Snake[]
  food: number[]
  scores: Record<string, number>
  /** Marker number per player; stable for the whole game. */
  markers: Record<string, number>
  winner: string | null
}

type Ctx = GameContext<SnakesContract>

const opposite = (dir: Direction): Direction => ((dir + 2) % 4) as Direction
const cellKey = (x: number, y: number): number => y * GRID_W + x

export function tickMs(ticks: number): number {
  return Math.max(TICK_MIN_MS, TICK_START_MS - Math.floor(ticks / 60) * 5)
}

function freeMarker(state: SnakesState): number {
  const used = Object.values(state.markers)
  for (let n = 1; n <= MAX_SNAKES; n++) if (!used.includes(n)) return n
  return 0
}

function foodIndex(state: SnakesState, x: number, y: number): number {
  for (let i = 0; i < state.food.length; i += 2) if (state.food[i] === x && state.food[i + 1] === y) return i
  return -1
}

function bodyCells(state: SnakesState): Set<number> {
  const taken = new Set<number>()
  for (const snake of state.snakes) {
    if (!snake.alive) continue
    for (let i = 0; i < snake.cells.length; i += 2) taken.add(cellKey(snake.cells[i]!, snake.cells[i + 1]!))
  }
  return taken
}

function placeFood(state: SnakesState, ctx: Ctx, wanted: number): void {
  const taken = bodyCells(state)
  for (let i = 0; i < state.food.length; i += 2) taken.add(cellKey(state.food[i]!, state.food[i + 1]!))
  // Random tries first; they almost always hit a free cell. Give up quietly on a crowded board.
  for (let tries = 0; state.food.length / 2 < wanted && tries < 200; tries++) {
    const x = ctx.randomInt(GRID_W)
    const y = ctx.randomInt(GRID_H)
    if (taken.has(cellKey(x, y))) continue
    taken.add(cellKey(x, y))
    state.food.push(x, y)
  }
}

function beginRound(state: SnakesState, ctx: Ctx): void {
  state.round++
  state.phase = 'countdown'
  state.ticks = 0
  state.winner = null
  state.food = []
  state.snakes = []
  for (const player of ctx.players) {
    const n = state.markers[player.id]
    const spawn = n ? SPAWNS[n - 1] : undefined
    if (!n || !spawn) continue
    const [x, y, dir] = spawn
    const cells: number[] = []
    // The body trails behind the head, away from the heading.
    for (let i = 0; i < START_LENGTH; i++) cells.push(x - DX[dir]! * i, y - DY[dir]! * i)
    state.snakes.push({ id: player.id, n, cells, dir, queue: [], alive: true, grow: 0 })
  }
  placeFood(state, ctx, Math.max(2, state.snakes.length + 1))
  state.startsAt = ctx.now + COUNTDOWN_MS
  ctx.setTimer('go', COUNTDOWN_MS)
}

function endRound(state: SnakesState, ctx: Ctx): void {
  ctx.clearTimer('tick')
  const alive = state.snakes.filter((snake) => snake.alive)
  // With one snake on the board there is nobody to outlast, so no winner and no bonus.
  const winner = state.snakes.length > 1 && alive.length === 1 ? alive[0]! : null
  if (winner) state.scores[winner.id] = (state.scores[winner.id] ?? 0) + WIN_BONUS
  state.winner = winner ? winner.id : null
  state.phase = 'roundOver'
  ctx.setTimer('nextRound', ROUND_OVER_MS)
}

/** The round runs while more than one snake is alive, or while a lone player's snake is. */
function roundIsOver(state: SnakesState): boolean {
  const alive = state.snakes.filter((snake) => snake.alive).length
  return alive <= (state.snakes.length > 1 ? 1 : 0)
}

function kill(state: SnakesState, ctx: Ctx, snake: Snake): void {
  snake.alive = false
  // A crashed snake leaves food behind: every third cell of its body.
  for (let i = 0; i < snake.cells.length; i += 6) {
    const x = snake.cells[i]!
    const y = snake.cells[i + 1]!
    if (state.food.length / 2 < MAX_FOOD && foodIndex(state, x, y) < 0) state.food.push(x, y)
  }
  snake.cells = []
  snake.queue = []
  ctx.emit('crash', { n: snake.n })
}

/** One move of every snake. */
function step(state: SnakesState, ctx: Ctx): void {
  const alive = state.snakes.filter((snake) => snake.alive)

  // 1. Take one queued turn each. A turn into the snake's own neck is dropped.
  for (const snake of alive) {
    while (snake.queue.length > 0) {
      const next = snake.queue.shift()!
      if (next !== snake.dir && next !== opposite(snake.dir)) {
        snake.dir = next
        break
      }
    }
  }

  // 2. Where every head goes, and whether that snake keeps its tail this move.
  const heads = alive.map((snake) => ({ x: snake.cells[0]! + DX[snake.dir]!, y: snake.cells[1]! + DY[snake.dir]! }))
  const eats = heads.map((head) => foodIndex(state, head.x, head.y) >= 0)

  // 3. Cells that are body after this move. A tail that moves away frees its cell in the same move.
  const body = new Set<number>()
  alive.forEach((snake, index) => {
    const keepsTail = snake.grow > 0 || eats[index]
    const end = snake.cells.length - (keepsTail ? 0 : 2)
    for (let i = 0; i < end; i += 2) body.add(cellKey(snake.cells[i]!, snake.cells[i + 1]!))
  })

  // 4. Who crashes: into a wall, into a body, or head-on into another head.
  const headCounts = new Map<number, number>()
  for (const head of heads) headCounts.set(cellKey(head.x, head.y), (headCounts.get(cellKey(head.x, head.y)) ?? 0) + 1)
  const crashed = heads.map(
    (head) => head.x < 0 || head.y < 0 || head.x >= GRID_W || head.y >= GRID_H || body.has(cellKey(head.x, head.y)) || headCounts.get(cellKey(head.x, head.y))! > 1,
  )

  // 5. Move the survivors, then clear the crashed.
  alive.forEach((snake, index) => {
    if (crashed[index]) return
    const head = heads[index]!
    snake.cells.unshift(head.x, head.y)
    const food = foodIndex(state, head.x, head.y)
    if (food >= 0) {
      state.food.splice(food, 2)
      snake.grow += GROW_PER_FOOD
      state.scores[snake.id] = (state.scores[snake.id] ?? 0) + FOOD_POINTS
    }
    if (snake.grow > 0) snake.grow--
    else snake.cells.length -= 2
  })
  alive.forEach((snake, index) => {
    if (crashed[index]) kill(state, ctx, snake)
  })

  state.ticks++
  if (roundIsOver(state)) {
    endRound(state, ctx)
    return
  }
  placeFood(state, ctx, Math.max(2, state.snakes.filter((snake) => snake.alive).length + 1))
  ctx.setTimer('tick', tickMs(state.ticks))
}

function rankOf(state: SnakesState, players: readonly Player[], id: string): number {
  const mine = state.scores[id] ?? 0
  return 1 + players.filter((p) => (state.scores[p.id] ?? 0) > mine).length
}

export const snakes = defineGame<SnakesContract, SnakesState>({
  id: 'snakes',
  name: 'Snakes',
  players: { min: 1, max: MAX_SNAKES },
  lateJoin: true,

  setup(ctx) {
    const scores: Record<string, number> = {}
    const markers: Record<string, number> = {}
    ctx.players.forEach((player, index) => {
      scores[player.id] = 0
      markers[player.id] = index + 1
    })
    return { phase: 'countdown', round: 0, startsAt: ctx.now, ticks: 0, snakes: [], food: [], scores, markers, winner: null }
  },

  start(state, ctx) {
    beginRound(state, ctx)
  },

  actions: {
    turn: {
      input: v.object({ dir: v.oneOf([UP, RIGHT, DOWN, LEFT]) }),
      run(state, ctx, payload) {
        if (state.phase !== 'running' && state.phase !== 'countdown') return
        const snake = state.snakes.find((s) => s.id === ctx.player.id)
        if (!snake || !snake.alive || snake.queue.length >= MAX_QUEUED_TURNS) return
        // Compare with where the snake will be heading once the turns already queued are applied.
        const heading = snake.queue.length > 0 ? snake.queue[snake.queue.length - 1]! : snake.dir
        if (payload.dir === heading || payload.dir === opposite(heading)) return
        snake.queue.push(payload.dir)
      },
    },
  },

  timers: {
    go(state, ctx) {
      state.phase = 'running'
      ctx.setTimer('tick', tickMs(0))
    },
    tick(state, ctx) {
      if (state.phase === 'running') step(state, ctx)
    },
    nextRound(state, ctx) {
      if (state.round < ROUNDS) {
        beginRound(state, ctx)
        return
      }
      state.phase = 'final'
      state.snakes = []
      state.food = []
      ctx.setTimer('finish', FINAL_MS)
    },
    finish(_state, ctx) {
      ctx.end()
    },
  },

  /** A late joiner gets a marker now and a snake when the next round starts. */
  onPlayerJoin(state, _ctx, player) {
    state.scores[player.id] = 0
    const n = freeMarker(state)
    if (n > 0) state.markers[player.id] = n
  },

  onPlayerLeave(state, ctx, player) {
    delete state.scores[player.id]
    delete state.markers[player.id]
    const wasOnBoard = state.snakes.some((snake) => snake.id === player.id)
    state.snakes = state.snakes.filter((snake) => snake.id !== player.id)
    if (wasOnBoard && state.phase === 'running' && roundIsOver(state)) endRound(state, ctx)
  },

  views: {
    host(state, ctx) {
      const list: SnakeInfo[] = ctx.players
        .filter((player) => state.markers[player.id])
        .map((player) => {
          const snake = state.snakes.find((s) => s.id === player.id)
          return {
            id: player.id,
            name: player.name,
            n: state.markers[player.id]!,
            alive: snake?.alive ?? false,
            score: state.scores[player.id] ?? 0,
            cells: snake?.alive ? snake.cells : [],
          }
        })
      const winner = state.winner ? (ctx.players.find((p) => p.id === state.winner)?.name ?? null) : null
      return { phase: state.phase, round: state.round, rounds: ROUNDS, startsAt: state.startsAt, snakes: list, food: state.food, winner }
    },

    player(state, ctx, player) {
      const snake = state.snakes.find((s) => s.id === player.id)
      return {
        phase: state.phase,
        n: state.markers[player.id] ?? 0,
        onBoard: snake !== undefined,
        alive: snake?.alive ?? false,
        score: state.scores[player.id] ?? 0,
        length: snake ? snake.cells.length / 2 : 0,
        rank: rankOf(state, ctx.players, player.id),
        of: ctx.players.length,
        startsAt: state.startsAt,
      }
    },
  },
})
