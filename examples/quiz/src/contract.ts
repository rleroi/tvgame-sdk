/**
 * Quiz contract: the types shared by the game logic (server) and the views (TV, phone).
 * Types only. Views import from here and never from logic.ts, so questions and answers stay on the server.
 */

export interface QuizScore {
  id: string
  name: string
  score: number
  /** Points gained in the question just revealed. */
  gained: number
}

export type QuizHostView =
  | {
      phase: 'question'
      index: number
      total: number
      question: string
      choices: string[]
      /** Server time in ms at which answering closes. */
      endsAt: number
      answered: number
      players: number
    }
  | {
      phase: 'reveal'
      index: number
      total: number
      question: string
      choices: string[]
      correct: number
      /** How many players picked each choice. */
      counts: number[]
      scores: QuizScore[]
    }
  | { phase: 'final'; scores: QuizScore[] }

export type QuizPlayerView =
  | { phase: 'question'; index: number; choices: string[]; endsAt: number; picked: number | null }
  | { phase: 'reveal'; index: number; choices: string[]; correct: number; picked: number | null; gained: number; score: number }
  | { phase: 'final'; score: number; rank: number; of: number }

export interface QuizContract {
  hostView: QuizHostView
  playerView: QuizPlayerView
  actions: {
    /** `q` is the question index the player was looking at, so a late tap cannot land on the next question. */
    answer: { q: number; choice: number }
  }
  events: Record<never, never>
  streams: Record<never, never>
}
