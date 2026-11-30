/**
 * Reaction contract: the types shared by the game logic (server) and the views (TV, phone).
 * Views import from here and never from logic.ts.
 */

export interface ReactionScore {
  name: string
  score: number
}

/** One player's outcome in a round. */
export interface ReactionResult {
  name: string
  /** Reaction time in ms. Null if the player tapped too early or not at all. */
  ms: number | null
  tooEarly: boolean
  /** Points won this round. */
  points: number
}

export type ReactionHostView =
  | { phase: 'wait' | 'go'; round: number; rounds: number; tapped: number; players: number; tooEarly: string[] }
  | { phase: 'result'; round: number; rounds: number; results: ReactionResult[]; nextAt: number }
  | { phase: 'final'; scores: ReactionScore[] }

export interface ReactionPlayerView {
  /** Phones are not told when the light turns green: `play` covers both waiting and green. */
  phase: 'play' | 'result' | 'final'
  round: number
  /** What this player did this round. */
  status: 'ready' | 'tooEarly' | 'tapped'
  /** This player's reaction time this round, once they tapped in time. */
  ms: number | null
  score: number
}

export interface ReactionContract {
  hostView: ReactionHostView
  playerView: ReactionPlayerView
  actions: {
    /** `round` is the round the player was looking at, so a tap that arrives late cannot count for the next round. */
    tap: { round: number }
  }
  events: {
    /** Someone tapped before green. A cue for the TV to flash; the view already lists who is out. */
    falseStart: { name: string }
  }
  streams: Record<never, never>
}
