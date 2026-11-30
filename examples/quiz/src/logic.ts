import { defineGame, v } from '@tvgame/game'
import type { GameContext, Player, ViewContext } from '@tvgame/game'
import type { QuizContract, QuizScore } from './contract.ts'
import { QUESTIONS } from './questions.ts'

export const QUESTION_MS = 15_000
export const REVEAL_MS = 6_000
export const FINAL_MS = 30_000
export const ROUNDS = 5

interface Answer {
  choice: number
  /** Server time the answer arrived. */
  at: number
}

export interface QuizState {
  phase: 'question' | 'reveal' | 'final'
  /** Indexes into QUESTIONS for this game, in play order. */
  order: number[]
  index: number
  startedAt: number
  endsAt: number
  answers: Record<string, Answer>
  scores: Record<string, number>
  /** Points each player gained in the current question; filled at reveal. */
  gained: Record<string, number>
}

type Ctx = GameContext<QuizContract>

function current(state: QuizState): (typeof QUESTIONS)[number] {
  return QUESTIONS[state.order[state.index]!]!
}

function beginQuestion(state: QuizState, ctx: Ctx): void {
  state.phase = 'question'
  state.answers = {}
  state.gained = {}
  state.startedAt = ctx.now
  state.endsAt = ctx.now + QUESTION_MS
  ctx.setTimer('reveal', QUESTION_MS)
}

function reveal(state: QuizState, ctx: Ctx): void {
  ctx.clearTimer('reveal')
  const correct = current(state).correct
  for (const player of ctx.players) {
    const answer = state.answers[player.id]
    let gained = 0
    if (answer && answer.choice === correct) {
      // Half the points for being right, the other half for speed.
      const left = Math.max(0, state.endsAt - answer.at) / QUESTION_MS
      gained = 500 + Math.round(500 * left)
    }
    state.gained[player.id] = gained
    state.scores[player.id] = (state.scores[player.id] ?? 0) + gained
  }
  state.phase = 'reveal'
  ctx.setTimer('next', REVEAL_MS)
}

/** Reveals early once every player who is still connected has answered. */
function revealIfAllAnswered(state: QuizState, ctx: Ctx): void {
  if (state.phase !== 'question') return
  const waiting = ctx.players.filter((p) => p.connected && !state.answers[p.id])
  if (waiting.length === 0 && Object.keys(state.answers).length > 0) reveal(state, ctx)
}

function scoreboard(state: QuizState, players: readonly Player[]): QuizScore[] {
  return players
    .map((p) => ({ id: p.id, name: p.name, score: state.scores[p.id] ?? 0, gained: state.gained[p.id] ?? 0 }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
}

function rankOf(state: QuizState, ctx: ViewContext, player: Player): number {
  const mine = state.scores[player.id] ?? 0
  return 1 + ctx.players.filter((p) => (state.scores[p.id] ?? 0) > mine).length
}

export const quiz = defineGame<QuizContract, QuizState>({
  id: 'quiz',
  name: 'Quiz',
  players: { min: 1, max: 12 },
  lateJoin: true,

  setup(ctx) {
    const rounds = Math.min(ROUNDS, QUESTIONS.length)
    const scores: Record<string, number> = {}
    for (const player of ctx.players) scores[player.id] = 0
    return {
      phase: 'question',
      order: ctx.shuffle(QUESTIONS.map((_, i) => i)).slice(0, rounds),
      index: 0,
      startedAt: ctx.now,
      endsAt: ctx.now,
      answers: {},
      scores,
      gained: {},
    }
  },

  start(state, ctx) {
    beginQuestion(state, ctx)
  },

  actions: {
    answer: {
      input: v.object({ q: v.int(0, 999), choice: v.int(0, 3) }),
      run(state, ctx, payload) {
        if (state.phase !== 'question') return
        // A tap that was on its way when the question changed belongs to the old question: drop it.
        if (payload.q !== state.index) return
        if (state.answers[ctx.player.id]) return
        state.answers[ctx.player.id] = { choice: payload.choice, at: ctx.now }
        revealIfAllAnswered(state, ctx)
      },
    },
  },

  timers: {
    reveal(state, ctx) {
      if (state.phase === 'question') reveal(state, ctx)
    },
    next(state, ctx) {
      if (state.index + 1 < state.order.length) {
        state.index++
        beginQuestion(state, ctx)
        return
      }
      state.phase = 'final'
      state.gained = {}
      ctx.setTimer('finish', FINAL_MS)
    },
    finish(_state, ctx) {
      ctx.end()
    },
  },

  onPlayerJoin(state, _ctx, player) {
    state.scores[player.id] = 0
  },

  onPlayerLeave(state, ctx, player) {
    delete state.answers[player.id]
    delete state.scores[player.id]
    delete state.gained[player.id]
    revealIfAllAnswered(state, ctx)
  },

  views: {
    host(state, ctx) {
      if (state.phase === 'final') return { phase: 'final', scores: scoreboard(state, ctx.players) }
      const question = current(state)
      const base = { index: state.index, total: state.order.length, question: question.text, choices: [...question.choices] }
      if (state.phase === 'question') {
        return { phase: 'question', ...base, endsAt: state.endsAt, answered: Object.keys(state.answers).length, players: ctx.players.length }
      }
      const counts = question.choices.map((_, choice) => Object.values(state.answers).filter((a) => a.choice === choice).length)
      return { phase: 'reveal', ...base, correct: question.correct, counts, scores: scoreboard(state, ctx.players) }
    },

    player(state, ctx, player) {
      if (state.phase === 'final') {
        return { phase: 'final', score: state.scores[player.id] ?? 0, rank: rankOf(state, ctx, player), of: ctx.players.length }
      }
      const question = current(state)
      const picked = state.answers[player.id]?.choice ?? null
      if (state.phase === 'question') {
        return { phase: 'question', index: state.index, choices: [...question.choices], endsAt: state.endsAt, picked }
      }
      return {
        phase: 'reveal',
        index: state.index,
        choices: [...question.choices],
        correct: question.correct,
        picked,
        gained: state.gained[player.id] ?? 0,
        score: state.scores[player.id] ?? 0,
      }
    },
  },
})
