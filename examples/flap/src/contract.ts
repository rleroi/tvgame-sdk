/**
 * Flap contract: types, world constants and the flight formula shared by the logic (server) and the views (TV, phone).
 * Views import from here and never from logic.ts.
 */

/** World size in units. 2:1, so it fills a 16:9 screen below a score bar. y grows downward. */
export const WORLD_W = 960
export const WORLD_H = 480
/** Top of the ground. A bird that touches it is out. */
export const FLOOR_Y = 440

/** Drawn radius of a bird, and the slightly smaller radius used for collisions. */
export const BIRD_R = 16
export const HIT_R = 12

/** Birds fly side by side: marker 1 at FIRST_X, each next one SLOT_DX further right. */
export const FIRST_X = 96
export const SLOT_DX = 56
export const MAX_BIRDS = 8

export const GATE_W = 60

/** Units per second squared, and the fastest a bird falls, in units per second. */
export const GRAVITY = 1100
export const MAX_FALL = 520

/** Time between server steps. The TV draws the moments in between with `fly`. */
export const TICK_MS = 50

/** Bird colours by marker number minus one. Every bird also carries its player's name, so colour is never the only cue. */
export const BIRD_COLORS = ['#66bb6a', '#42a5f5', '#ef5350', '#ffca28', '#ba68c8', '#26c6da', '#ff8a65', '#f06292'] as const

export function slotX(n: number): number {
  return FIRST_X + (n - 1) * SLOT_DX
}

/**
 * Free fall for `seconds` from height `y` at vertical speed `vy`. Returns [y, vy].
 * The server steps with it and the TV fills in the frames between two steps with it, so both agree.
 */
export function fly(y: number, vy: number, seconds: number): [y: number, vy: number] {
  const next = Math.min(MAX_FALL, vy + GRAVITY * seconds)
  return [y + ((vy + next) / 2) * seconds, next]
}

export type FlapPhase = 'countdown' | 'running' | 'roundOver' | 'final'

export interface BirdInfo {
  id: string
  name: string
  /** Marker number, 1 to 8: picks the colour and the place in the row. */
  n: number
  /** False while waiting for the next round (joined late). */
  onBoard: boolean
  alive: boolean
  /** Distance flown so far in the whole game, in metres. Counts up while the bird flies. */
  score: number
  /** Centre of the bird at server time `at`. A bird that is out drifts left with the world. */
  x: number
  y: number
  /** Vertical speed in units per second; positive is down. */
  vy: number
}

export interface FlapHostView {
  phase: FlapPhase
  round: number
  rounds: number
  /** Server time in ms when the round starts moving. Meaningful during the countdown. */
  startsAt: number
  /** Server time in ms of the step this view shows. */
  at: number
  /** How fast the world scrolls left, in units per second. 0 when nothing moves. */
  speed: number
  /** Distance scrolled this round, for drawing the ground. */
  dist: number
  birds: BirdInfo[]
  /** x0, gapY0, gap0, x1, gapY1, gap1, ... x is a gate's left edge, gapY the middle of its opening, gap its height. */
  gates: number[]
  /** Name of the bird that flew furthest in the round just finished, if one did. */
  winner: string | null
}

export interface FlapPlayerView {
  phase: FlapPhase
  /** This player's marker number. */
  n: number
  /** False while waiting for the next round (joined late). */
  onBoard: boolean
  alive: boolean
  /** Distance flown in the whole game, in metres. A round is added when this player's bird crashes. */
  score: number
  /** Distance flown in this round, in metres, once the bird has crashed. Null while it flies or waits. */
  flown: number | null
  rank: number
  of: number
  startsAt: number
}

export interface FlapContract {
  hostView: FlapHostView
  playerView: FlapPlayerView
  actions: {
    /** The one control: a tap makes the bird jump. */
    flap: undefined
  }
  events: {
    /** A bird crashed. A cue (phone buzz); the views already show who is flying. */
    crash: { n: number }
  }
  streams: Record<never, never>
}
