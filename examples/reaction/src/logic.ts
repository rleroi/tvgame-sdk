import { defineGame, v } from '@tvgame/game'
import type { GameContext, Player } from '@tvgame/game'
import type { ReactionContract, ReactionResult, ReactionScore } from './contract.ts'

export const ROUNDS = 5
/** Green comes after a random wait between these two, so nobody can count it out. */
export const WAIT_MIN_MS = 2_000
export const WAIT_MAX_MS = 5_000
/** How long the light stays green if somebody never taps. */
export const GO_MS = 3_000
export const RESULT_MS = 5_000
export const FINAL_MS = 30_000
/** Points for the fastest, second and third tap of a round. */
export const POINTS = [3, 2, 1]

export interface ReactionState {
  phase: 'wait' | 'go' | 'result' | 'final'
  round: number
  /** Server time the light turned green. Stays on the server: no view carries it. */
  goAt: number
  /** Ids of players who tapped before green this round. */
  tooEarly: string[]
  /** Reaction time in ms per player id, for taps after green. */
  taps: Record<string, number>
  scores: Record<string, number>
  /** Server time the next round starts. The result screen counts down to it. */
  nextAt: number
}

type Ctx = GameContext<ReactionContract>

function beginRound(state: ReactionState, ctx: Ctx): void {
  state.round++
  state.phase = 'wait'
  state.goAt = 0
  state.tooEarly = []
  state.taps = {}
  ctx.setTimer('green', WAIT_MIN_MS + ctx.randomInt(WAIT_MAX_MS - WAIT_MIN_MS))
}

/** Players who tapped in time, fastest first. */
function ranking(state: ReactionState, players: readonly Player[]): Player[] {
  return players.filter((p) => p.id in state.taps).sort((a, b) => state.taps[a.id]! - state.taps[b.id]!)
}

function endRound(state: ReactionState, ctx: Ctx): void {
  ctx.clearTimer('green')
  ctx.clearTimer('timeout')
  ranking(state, ctx.players).forEach((player, place) => {
    state.scores[player.id] = (state.scores[player.id] ?? 0) + (POINTS[place] ?? 0)
  })
  state.phase = 'result'
  state.nextAt = ctx.now + RESULT_MS
  ctx.setTimer('next', RESULT_MS)
}

/** The round is decided once every connected player has tapped, in time or too early. */
function endRoundIfDecided(state: ReactionState, ctx: Ctx): void {
  const waiting = ctx.players.filter((p) => p.connected && !(p.id in state.taps) && !state.tooEarly.includes(p.id))
  if (waiting.length === 0) endRound(state, ctx)
}

function resultsOf(state: ReactionState, players: readonly Player[]): ReactionResult[] {
  const ranked = ranking(state, players)
  const rest = players.filter((p) => !(p.id in state.taps))
  return [
    ...ranked.map((p, place) => ({ name: p.name, ms: state.taps[p.id]!, tooEarly: false, points: POINTS[place] ?? 0 })),
    ...rest.map((p) => ({ name: p.name, ms: null, tooEarly: state.tooEarly.includes(p.id), points: 0 })),
  ]
}

function scoreboard(state: ReactionState, players: readonly Player[]): ReactionScore[] {
  return players.map((p) => ({ name: p.name, score: state.scores[p.id] ?? 0 })).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
}

export const reaction = defineGame<ReactionContract, ReactionState>({
  id: 'reaction',
  name: 'Reaction',
  players: { min: 1, max: 8 },
  lateJoin: true,

  setup(ctx) {
    const scores: Record<string, number> = {}
    for (const player of ctx.players) scores[player.id] = 0
    return { phase: 'wait', round: 0, goAt: 0, tooEarly: [], taps: {}, scores, nextAt: 0 }
  },

  start(state, ctx) {
    beginRound(state, ctx)
  },

  actions: {
    tap: {
      input: v.object({ round: v.int(1, ROUNDS) }),
      run(state, ctx, payload) {
        const id = ctx.player.id
        // A tap that was on its way when the round changed belongs to the old round: drop it.
        if (payload.round !== state.round) return
        if (id in state.taps || state.tooEarly.includes(id)) return
        if (state.phase === 'wait') {
          state.tooEarly.push(id)
          ctx.emit('falseStart', { name: ctx.player.name }, 'host')
        } else if (state.phase === 'go') {
          state.taps[id] = ctx.now - state.goAt
        } else {
          return
        }
        endRoundIfDecided(state, ctx)
      },
    },
  },

  timers: {
    green(state, ctx) {
      state.phase = 'go'
      state.goAt = ctx.now
      ctx.setTimer('timeout', GO_MS)
    },
    timeout(state, ctx) {
      endRound(state, ctx)
    },
    next(state, ctx) {
      if (state.round < ROUNDS) {
        beginRound(state, ctx)
        return
      }
      state.phase = 'final'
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
    delete state.scores[player.id]
    delete state.taps[player.id]
    state.tooEarly = state.tooEarly.filter((id) => id !== player.id)
    // The round may have been waiting for this player only.
    if (state.phase === 'wait' || state.phase === 'go') endRoundIfDecided(state, ctx)
  },

  views: {
    host(state, ctx) {
      if (state.phase === 'final') return { phase: 'final', scores: scoreboard(state, ctx.players) }
      if (state.phase === 'result') {
        return { phase: 'result', round: state.round, rounds: ROUNDS, results: resultsOf(state, ctx.players), nextAt: state.nextAt }
      }
      return {
        phase: state.phase,
        round: state.round,
        rounds: ROUNDS,
        tapped: Object.keys(state.taps).length,
        players: ctx.players.length,
        tooEarly: ctx.players.filter((p) => state.tooEarly.includes(p.id)).map((p) => p.name),
      }
    },

    player(state, _ctx, player) {
      const id = player.id
      return {
        // `wait` and `go` look the same to a phone: the green light is for the TV only.
        phase: state.phase === 'result' || state.phase === 'final' ? state.phase : 'play',
        round: state.round,
        status: state.tooEarly.includes(id) ? 'tooEarly' : id in state.taps ? 'tapped' : 'ready',
        ms: state.taps[id] ?? null,
        score: state.scores[id] ?? 0,
      }
    },
  },
})
