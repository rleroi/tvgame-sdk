/**
 * Snakes contract: types and arena constants shared by the logic (server) and the views (TV, phone).
 * Views import from here and never from logic.ts.
 */

/** Arena size in cells. 2:1, so it fills a 16:9 screen below a score bar. */
export const GRID_W = 48
export const GRID_H = 24

export const UP = 0
export const RIGHT = 1
export const DOWN = 2
export const LEFT = 3
export type Direction = 0 | 1 | 2 | 3

export const MAX_SNAKES = 8

/** Snake colours by marker number minus one. Every snake also shows its number, so colour is never the only cue. */
export const SNAKE_COLORS = ['#66bb6a', '#42a5f5', '#ef5350', '#ffca28', '#ba68c8', '#26c6da', '#ff8a65', '#f06292'] as const

export type SnakesPhase = 'countdown' | 'running' | 'roundOver' | 'final'

export interface SnakeInfo {
  id: string
  name: string
  /** Marker number, 1 to 8: picks the colour and is drawn on the head. */
  n: number
  alive: boolean
  score: number
  /** x0, y0, x1, y1, ... head first. Empty when the snake is not on the board. */
  cells: number[]
}

export interface SnakesHostView {
  phase: SnakesPhase
  round: number
  rounds: number
  /** Server time in ms when the round starts moving. Meaningful during the countdown. */
  startsAt: number
  snakes: SnakeInfo[]
  /** x0, y0, x1, y1, ... */
  food: number[]
  /** Name of the last snake alive in the round just finished, if there was one. */
  winner: string | null
}

export interface SnakesPlayerView {
  phase: SnakesPhase
  /** This player's marker number. */
  n: number
  /** False while waiting for the next round (joined late). */
  onBoard: boolean
  alive: boolean
  score: number
  length: number
  rank: number
  of: number
  startsAt: number
}

export interface SnakesContract {
  hostView: SnakesHostView
  playerView: SnakesPlayerView
  actions: {
    /** Absolute direction, as seen on the TV. */
    turn: { dir: Direction }
  }
  events: {
    /** A snake crashed. A cue (phone buzz, later a sound); the views already show who is alive. */
    crash: { n: number }
  }
  streams: Record<never, never>
}
