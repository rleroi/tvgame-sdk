/**
 * Pictionary contract: types and drawing constants shared by the logic (server) and the views (TV, phone).
 * No words, no secrets. Views import from here and never from logic.ts.
 */

/** Drawing coordinates are integers on this fixed 4:3 pad, whatever the size of the canvas showing it. */
export const PAD_WIDTH = 1000
export const PAD_HEIGHT = 750

/** Pen colours, by index. The last one is the paper colour and works as an eraser. */
export const COLORS = ['#16181d', '#d32f2f', '#1565c0', '#2e7d32', '#f9a825', '#6a1b9a', '#ffffff'] as const
export const PAPER = '#ffffff'
/** Pen widths in pad units, by index. */
export const WIDTHS = [6, 16, 44] as const

/** Longest point list one stroke message may carry: 64 points. */
export const MAX_POINTS = 128

/** A piece of a stroke. A long stroke arrives as several segments with the same `s`. */
export interface Segment {
  /** Stroke id, so pieces of one stroke can be told from the next stroke. */
  s: number
  /** Index into COLORS. */
  c: number
  /** Index into WIDTHS. */
  w: number
  /** x0, y0, x1, y1, ... A single pair is a dot. */
  p: number[]
}

export interface PicScore {
  id: string
  name: string
  score: number
  /** Points gained in the turn just revealed. */
  gained: number
}

interface TurnInfo {
  /** Turn number, from 1. */
  turn: number
  turns: number
  drawer: string
  scores: PicScore[]
}

export type PicHostView =
  | ({ phase: 'choosing'; endsAt: number } & TurnInfo)
  | ({
      phase: 'drawing'
      endsAt: number
      /** The word as blanks, for example `_ _ _   _ _ _ _ _`. */
      hint: string
      /** Names of players who have it. */
      guessed: string[]
      /** Latest wrong guesses. */
      feed: { name: string; text: string }[]
    } & TurnInfo)
  | ({ phase: 'reveal'; word: string } & TurnInfo)
  | { phase: 'final'; scores: PicScore[] }

export type PicPlayerView =
  | { phase: 'choosing'; role: 'draw'; options: string[]; endsAt: number }
  | { phase: 'choosing'; role: 'guess'; drawer: string }
  | { phase: 'drawing'; role: 'draw'; word: string; endsAt: number }
  | { phase: 'drawing'; role: 'guess'; drawer: string; hint: string; endsAt: number; guessed: boolean; lastGuess: string | null }
  | { phase: 'reveal'; word: string; gained: number; score: number }
  | { phase: 'final'; score: number; rank: number; of: number }

export interface PicContract {
  hostView: PicHostView
  playerView: PicPlayerView
  actions: {
    /** Drawer picks one of the offered words. */
    choose: { index: number }
    stroke: { id: number; color: number; width: number; points: number[] }
    clear: undefined
    guess: { text: string }
  }
  events: {
    /** Someone guessed the word. A cue for the TV; not needed for correctness. */
    correct: { name: string }
  }
  streams: {
    /** The drawing. Kept and replayed by the SDK, so a TV that reloads gets the picture back. */
    canvas: Segment
  }
}
