import { createTestSession } from '@tvgame/game/testing'
import type { TestSession } from '@tvgame/game/testing'
import { describe, expect, it } from 'vitest'
import { DOWN, GRID_H, GRID_W, LEFT, RIGHT, UP } from './contract.ts'
import type { Direction, SnakesContract } from './contract.ts'
import { COUNTDOWN_MS, FINAL_MS, FOOD_POINTS, ROUND_OVER_MS, ROUNDS, snakes, START_LENGTH, TICK_MIN_MS, TICK_START_MS, tickMs, WIN_BONUS } from './logic.ts'
import type { SnakesState } from './logic.ts'

type Game = TestSession<SnakesContract, SnakesState>

const start = (players: string[] = ['Ann', 'Bob']): Game => createTestSession(snakes, { players, seed: 3 })
/** Starts a game and lets the countdown run out. */
function running(players?: string[]): Game {
  const t = start(players)
  t.advance(COUNTDOWN_MS)
  return t
}
/** One move. */
const tick = (t: Game): void => void t.advance(tickMs(t.state.ticks))
const snake = (t: Game, name: string) => t.state.snakes.find((s) => s.id === t.players.find((p) => p.name === name)!.id)!
const head = (t: Game, name: string): [number, number] => [snake(t, name).cells[0]!, snake(t, name).cells[1]!]
/** Test-only: puts a snake somewhere specific. `cells` is head first. */
function place(t: Game, name: string, cells: number[], dir: Direction): void {
  const s = snake(t, name)
  s.cells = cells
  s.dir = dir
  s.queue = []
  s.grow = 0
}
/** Test-only: removes food, so a scenario is not disturbed by a snake eating on its way. */
const clearFood = (t: Game): void => void (t.state.food.length = 0)

describe('snakes: setup and movement', () => {
  it('places every snake on its own row, shows them to the TV and tells each phone who it is', () => {
    const t = start(['Ann', 'Bob', 'Cy'])
    expect(t.state.phase).toBe('countdown')
    expect(t.state.snakes.map((s) => s.cells.length / 2)).toEqual([START_LENGTH, START_LENGTH, START_LENGTH])
    expect(new Set(t.state.snakes.map((s) => s.cells[1])).size).toBe(3)
    expect(t.state.food.length / 2).toBeGreaterThanOrEqual(3)

    const host = t.hostView()
    expect(host).toMatchObject({ phase: 'countdown', round: 1, rounds: ROUNDS, startsAt: t.now + COUNTDOWN_MS, winner: null })
    expect(host.snakes.map((s) => [s.name, s.n, s.alive])).toEqual([
      ['Ann', 1, true],
      ['Bob', 2, true],
      ['Cy', 3, true],
    ])
    expect(t.playerView('Bob')).toMatchObject({ n: 2, onBoard: true, alive: true, score: 0, length: START_LENGTH, of: 3 })
  })

  it('does not move during the countdown, then moves one cell per tick', () => {
    const t = start()
    const before = head(t, 'Ann')
    t.advance(COUNTDOWN_MS - 1)
    expect(head(t, 'Ann')).toEqual(before)
    t.advance(1)
    expect(t.state.phase).toBe('running')
    tick(t)
    expect(head(t, 'Ann')).toEqual([before[0] + 1, before[1]])
    expect(snake(t, 'Ann').cells.length / 2).toBe(START_LENGTH)
    tick(t)
    expect(head(t, 'Ann')).toEqual([before[0] + 2, before[1]])
  })

  it('speeds up over a round, down to a floor', () => {
    expect(tickMs(0)).toBe(TICK_START_MS)
    expect(tickMs(59)).toBe(TICK_START_MS)
    expect(tickMs(60)).toBe(TICK_START_MS - 5)
    expect(tickMs(100_000)).toBe(TICK_MIN_MS)
  })
})

describe('snakes: steering', () => {
  it('turns on the next move', () => {
    const t = running()
    clearFood(t)
    const [x, y] = head(t, 'Ann')
    t.act('Ann', 'turn', { dir: UP })
    tick(t)
    expect(head(t, 'Ann')).toEqual([x, y - 1])
    t.act('Ann', 'turn', { dir: LEFT })
    tick(t)
    expect(head(t, 'Ann')).toEqual([x - 1, y - 1])
  })

  it('ignores a press of the direction opposite to travel instead of killing the snake', () => {
    const t = running()
    clearFood(t)
    const [x, y] = head(t, 'Ann') // Ann starts heading right
    for (let i = 0; i < 5; i++) {
      t.act('Ann', 'turn', { dir: LEFT })
      tick(t)
    }
    expect(snake(t, 'Ann').alive).toBe(true)
    expect(head(t, 'Ann')).toEqual([x + 5, y])
    expect(snake(t, 'Ann').queue).toEqual([])
  })

  it('makes a U-turn from two quick presses over two moves, without crashing into itself', () => {
    const t = running()
    clearFood(t)
    const [x, y] = head(t, 'Ann')
    t.act('Ann', 'turn', { dir: DOWN })
    t.act('Ann', 'turn', { dir: LEFT })
    t.act('Ann', 'turn', { dir: UP }) // third press in one tick: the queue holds two, this one is dropped
    tick(t)
    expect(head(t, 'Ann')).toEqual([x, y + 1])
    tick(t)
    expect(head(t, 'Ann')).toEqual([x - 1, y + 1])
    tick(t)
    expect(head(t, 'Ann')).toEqual([x - 2, y + 1])
    expect(snake(t, 'Ann').alive).toBe(true)
  })

  it('refuses a reverse that is opposite to an already queued turn', () => {
    const t = running()
    t.act('Ann', 'turn', { dir: UP })
    t.act('Ann', 'turn', { dir: DOWN })
    expect(snake(t, 'Ann').queue).toEqual([UP])
  })

  it('rejects malformed turns and ignores turns from players without a snake', () => {
    const t = running()
    t.actRaw('Ann', 'turn', { dir: 4 })
    t.actRaw('Ann', 'turn', { dir: '1' })
    t.actRaw('Ann', 'turn', {})
    expect(t.rejects).toHaveLength(3)
    const dee = t.join('Dee')
    t.act('Dee', 'turn', { dir: UP })
    expect(t.state.snakes.some((s) => s.id === dee.id)).toBe(false)
    expect(t.faults).toEqual([])
  })
})

describe('snakes: eating and crashing', () => {
  it('grows and scores when a snake eats, and puts new food on the board', () => {
    const t = running()
    const [x, y] = head(t, 'Ann')
    t.state.food = [x + 1, y]
    tick(t)
    expect(t.state.scores[snake(t, 'Ann').id]).toBe(FOOD_POINTS)
    expect(t.state.food.length / 2).toBeGreaterThanOrEqual(3)
    expect(t.state.food.slice(0, 2)).not.toEqual([x + 1, y])
    clearFood(t)
    tick(t)
    tick(t)
    tick(t)
    expect(snake(t, 'Ann').cells.length / 2).toBe(START_LENGTH + 2)
    expect(t.playerView('Ann')).toMatchObject({ length: START_LENGTH + 2, score: FOOD_POINTS })
  })

  it('kills a snake that hits a wall; alone on the board that ends the round with no winner', () => {
    const t = running(['Ann'])
    clearFood(t)
    const [x] = head(t, 'Ann')
    for (let i = 0; i < GRID_W - 1 - x; i++) tick(t)
    expect(head(t, 'Ann')[0]).toBe(GRID_W - 1)
    expect(t.state.phase).toBe('running')
    tick(t)
    expect(t.state.phase).toBe('roundOver')
    expect(t.hostView()).toMatchObject({ winner: null })
    expect(t.hostView().snakes[0]).toMatchObject({ alive: false, cells: [], score: 0 })
    expect(t.events).toEqual([{ name: 'crash', data: { n: 1 }, to: 'all' }])
  })

  it('kills a snake that runs into another snake; the survivor wins the round and a bonus', () => {
    const t = running()
    clearFood(t)
    place(t, 'Ann', [8, 10, 7, 10, 6, 10, 5, 10], RIGHT)
    place(t, 'Bob', [10, 9, 10, 10, 10, 11, 10, 12], UP) // crossing Ann's row, moving up
    tick(t)
    expect(snake(t, 'Ann').alive).toBe(true)
    tick(t) // Ann's head reaches (10,10), which is Bob's body
    expect(snake(t, 'Ann').alive).toBe(false)
    expect(snake(t, 'Bob').alive).toBe(true)
    expect(t.state.phase).toBe('roundOver')
    expect(t.hostView()).toMatchObject({ winner: 'Bob' })
    expect(t.state.scores[snake(t, 'Bob').id]).toBe(WIN_BONUS)
    expect(t.playerView('Ann')).toMatchObject({ alive: false, rank: 2 })
    // The crashed snake left food where it lay: every third cell of its body (after the food that was refilled earlier).
    expect(t.state.food.slice(-4)).toEqual([9, 10, 6, 10])
  })

  it('kills both snakes in a head-on crash, into the same cell or through each other', () => {
    const same = running()
    clearFood(same)
    place(same, 'Ann', [8, 10, 7, 10, 6, 10, 5, 10], RIGHT)
    place(same, 'Bob', [12, 10, 13, 10, 14, 10, 15, 10], LEFT) // both reach (10,10) on the second move
    tick(same)
    tick(same)
    expect([snake(same, 'Ann').alive, snake(same, 'Bob').alive]).toEqual([false, false])
    expect(same.hostView()).toMatchObject({ phase: 'roundOver', winner: null })

    const swap = running()
    clearFood(swap)
    place(swap, 'Ann', [8, 10, 7, 10, 6, 10, 5, 10], RIGHT)
    place(swap, 'Bob', [9, 10, 10, 10, 11, 10, 12, 10], LEFT) // face to face: each moves into the other's head cell
    tick(swap)
    expect([snake(swap, 'Ann').alive, snake(swap, 'Bob').alive]).toEqual([false, false])
  })

  it('lets a snake move into the cell its own tail is leaving, but not into its body', () => {
    const t = running(['Ann'])
    clearFood(t)
    place(t, 'Ann', [5, 5, 5, 6, 6, 6, 6, 5], RIGHT) // a 2x2 loop: the head chases the tail
    tick(t)
    expect(snake(t, 'Ann').alive).toBe(true)
    expect(head(t, 'Ann')).toEqual([6, 5])

    place(t, 'Ann', [5, 5, 5, 6, 6, 6, 6, 5, 7, 5], RIGHT) // one longer: (6,5) is still body
    tick(t)
    expect(t.state.phase).toBe('roundOver')
  })
})

describe('snakes: rounds and players', () => {
  it('plays three rounds, keeps scores across them, shows a final ranking and ends', () => {
    const t = running(['Ann'])
    for (let round = 1; round <= ROUNDS; round++) {
      expect(t.hostView()).toMatchObject({ phase: 'running', round })
      t.state.food = [head(t, 'Ann')[0] + 1, head(t, 'Ann')[1]]
      for (let i = 0; i < GRID_W && t.state.phase === 'running'; i++) tick(t)
      expect(t.state.phase).toBe('roundOver')
      t.advance(ROUND_OVER_MS)
      if (round < ROUNDS) {
        expect(t.state.phase).toBe('countdown')
        expect(snake(t, 'Ann').cells.length / 2).toBe(START_LENGTH)
        t.advance(COUNTDOWN_MS)
      }
    }
    expect(t.hostView()).toMatchObject({ phase: 'final', food: [] })
    expect(t.playerView('Ann').score).toBeGreaterThanOrEqual(ROUNDS * FOOD_POINTS)
    expect(t.playerView('Ann')).toMatchObject({ phase: 'final', rank: 1, of: 1 })
    t.advance(FINAL_MS)
    expect(t.ended).toBe(true)
    expect(t.faults).toEqual([])
  })

  it('gives a late joiner a number at once and a snake in the next round', () => {
    const t = running()
    const dee = t.join('Dee')
    expect(t.playerView('Dee')).toMatchObject({ n: 3, onBoard: false, alive: false, score: 0 })
    expect(t.hostView().snakes.map((s) => [s.name, s.cells.length])).toContainEqual(['Dee', 0])

    place(t, 'Ann', [GRID_W - 1, 2, GRID_W - 2, 2, GRID_W - 3, 2, GRID_W - 4, 2], RIGHT)
    tick(t) // Ann hits the wall, Bob wins the round
    t.advance(ROUND_OVER_MS)
    expect(t.state.snakes.map((s) => s.id)).toContain(dee.id)
    expect(t.playerView('Dee')).toMatchObject({ onBoard: true, alive: true, length: START_LENGTH })
  })

  it('removes the snake of a player who leaves, and ends the round if that settles it', () => {
    const t = running(['Ann', 'Bob', 'Cy'])
    t.leave('Cy')
    expect(t.hostView().snakes.map((s) => s.name)).toEqual(['Ann', 'Bob'])
    expect(t.state.phase).toBe('running')

    place(t, 'Bob', [GRID_W - 1, 2, GRID_W - 2, 2, GRID_W - 3, 2, GRID_W - 4, 2], RIGHT)
    tick(t)
    expect(t.hostView()).toMatchObject({ phase: 'roundOver', winner: 'Ann' })
    expect(t.faults).toEqual([])
  })

  it('keeps every cell inside the arena for a whole unattended game', () => {
    const t = running(['Ann', 'Bob', 'Cy', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal'])
    for (let i = 0; i < 400 && !t.ended; i++) {
      for (const s of t.state.snakes) {
        for (let c = 0; c < s.cells.length; c += 2) {
          expect(s.cells[c]).toBeGreaterThanOrEqual(0)
          expect(s.cells[c]).toBeLessThan(GRID_W)
          expect(s.cells[c + 1]).toBeGreaterThanOrEqual(0)
          expect(s.cells[c + 1]).toBeLessThan(GRID_H)
        }
      }
      t.advance(200)
    }
    expect(t.faults).toEqual([])
    expect(t.state.round).toBeGreaterThan(1)
  })
})
