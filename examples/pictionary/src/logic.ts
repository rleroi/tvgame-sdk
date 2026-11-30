import { defineGame, invalid, v } from '@tvgame/game'
import type { GameContext, Player, Validator, ViewContext } from '@tvgame/game'
import { COLORS, MAX_POINTS, PAD_HEIGHT, PAD_WIDTH, WIDTHS } from './contract.ts'
import type { PicContract, PicScore } from './contract.ts'
import { WORDS } from './words.ts'

export const CHOOSE_MS = 12_000
export const DRAW_MS = 70_000
export const REVEAL_MS = 6_000
export const FINAL_MS = 30_000
export const WORD_OPTIONS = 3
export const MAX_SEGMENTS = 6000
const FEED_LENGTH = 5
const DRAWER_POINTS_PER_GUESSER = 150

export interface PicState {
  phase: 'choosing' | 'drawing' | 'reveal' | 'final'
  /** Player ids in drawing order. Each draws once. */
  order: string[]
  turn: number
  drawerId: string
  /** Indexes into WORDS offered to the drawer. */
  options: number[]
  /** Index into WORDS, once chosen. */
  word: number | null
  /** Words already offered this game, so they do not come back. */
  used: number[]
  endsAt: number
  /** Points earned by each player who guessed this turn's word. */
  guessed: Record<string, number>
  lastGuess: Record<string, string>
  feed: { name: string; text: string }[]
  scores: Record<string, number>
  gained: Record<string, number>
}

type Ctx = GameContext<PicContract>

/** Point list: an even number of integers, x within the pad width and y within its height. */
const points: Validator<number[]> = (raw) => {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > MAX_POINTS || raw.length % 2 !== 0) return invalid
  const out: number[] = []
  for (let i = 0; i < raw.length; i++) {
    const value: unknown = raw[i]
    const max = i % 2 === 0 ? PAD_WIDTH : PAD_HEIGHT
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) return invalid
    out.push(value)
  }
  return out
}

/** Compares guesses loosely: case, accents, spaces and punctuation do not matter. */
export function normalizeGuess(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '')
}

/** `ice cream` becomes `_ _ _   _ _ _ _ _`. */
export function hintFor(word: string): string {
  return word
    .split(' ')
    .map((part) => part.replace(/[a-z0-9]/gi, '_').split('').join(' '))
    .join('   ')
}

function nameOf(players: readonly Player[], id: string): string {
  return players.find((p) => p.id === id)?.name ?? 'Someone'
}

function scoreboard(state: PicState, players: readonly Player[]): PicScore[] {
  return players
    .map((p) => ({ id: p.id, name: p.name, score: state.scores[p.id] ?? 0, gained: state.gained[p.id] ?? 0 }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
}

function beginTurn(state: PicState, ctx: Ctx): void {
  // Skip drawers who have left the room since the order was made.
  while (state.turn < state.order.length && !ctx.players.some((p) => p.id === state.order[state.turn])) state.turn++
  if (state.turn >= state.order.length) {
    state.phase = 'final'
    state.gained = {}
    ctx.setTimer('finish', FINAL_MS)
    return
  }
  state.phase = 'choosing'
  state.drawerId = state.order[state.turn]!
  state.word = null
  state.guessed = {}
  state.lastGuess = {}
  state.feed = []
  state.gained = {}
  const unused = WORDS.map((_, i) => i).filter((i) => !state.used.includes(i))
  const pool = unused.length >= WORD_OPTIONS ? unused : WORDS.map((_, i) => i)
  state.options = ctx.shuffle(pool).slice(0, WORD_OPTIONS)
  state.used.push(...state.options)
  state.endsAt = ctx.now + CHOOSE_MS
  ctx.resetStream('canvas')
  ctx.setTimer('autoChoose', CHOOSE_MS)
}

function beginDrawing(state: PicState, ctx: Ctx, word: number): void {
  ctx.clearTimer('autoChoose')
  state.phase = 'drawing'
  state.word = word
  state.endsAt = ctx.now + DRAW_MS
  ctx.setTimer('timeUp', DRAW_MS)
}

function endTurn(state: PicState, ctx: Ctx): void {
  ctx.clearTimer('timeUp')
  ctx.clearTimer('autoChoose')
  const guessers = Object.keys(state.guessed)
  state.gained = { ...state.guessed }
  if (guessers.length > 0) state.gained[state.drawerId] = guessers.length * DRAWER_POINTS_PER_GUESSER
  for (const [id, points] of Object.entries(state.gained)) {
    if (id in state.scores) state.scores[id] = (state.scores[id] ?? 0) + points
  }
  state.phase = 'reveal'
  ctx.setTimer('next', REVEAL_MS)
}

function endTurnIfEveryoneGuessed(state: PicState, ctx: Ctx): void {
  if (state.phase !== 'drawing') return
  const waiting = ctx.players.filter((p) => p.id !== state.drawerId && p.connected && !(p.id in state.guessed))
  if (waiting.length === 0 && Object.keys(state.guessed).length > 0) endTurn(state, ctx)
}

function turnInfo(state: PicState, ctx: ViewContext): { turn: number; turns: number; drawer: string; scores: PicScore[] } {
  return {
    turn: state.turn + 1,
    turns: state.order.length,
    drawer: nameOf(ctx.players, state.drawerId),
    scores: scoreboard(state, ctx.players),
  }
}

export const pictionary = defineGame<PicContract, PicState>({
  id: 'pictionary',
  name: 'Pictionary',
  players: { min: 2, max: 8 },
  lateJoin: true,

  setup(ctx) {
    const scores: Record<string, number> = {}
    for (const player of ctx.players) scores[player.id] = 0
    return {
      phase: 'choosing',
      order: ctx.shuffle(ctx.players.map((p) => p.id)),
      turn: 0,
      drawerId: '',
      options: [],
      word: null,
      used: [],
      endsAt: ctx.now,
      guessed: {},
      lastGuess: {},
      feed: [],
      scores,
      gained: {},
    }
  },

  start(state, ctx) {
    beginTurn(state, ctx)
  },

  actions: {
    choose: {
      input: v.object({ index: v.int(0, WORD_OPTIONS - 1) }),
      run(state, ctx, payload) {
        if (state.phase !== 'choosing' || ctx.player.id !== state.drawerId) return
        const word = state.options[payload.index]
        if (word !== undefined) beginDrawing(state, ctx, word)
      },
    },

    stroke: {
      input: v.object({
        id: v.int(0, 1_000_000),
        color: v.int(0, COLORS.length - 1),
        width: v.int(0, WIDTHS.length - 1),
        points,
      }),
      run(state, ctx, payload) {
        if (state.phase !== 'drawing' || ctx.player.id !== state.drawerId) return
        // The drawing lives in a stream, not in the view: appends are tiny frames, and the SDK
        // replays the whole picture to a TV that reconnects.
        ctx.append('canvas', { s: payload.id, c: payload.color, w: payload.width, p: payload.points })
      },
    },

    clear: {
      input: v.none(),
      run(state, ctx) {
        if (state.phase !== 'drawing' || ctx.player.id !== state.drawerId) return
        ctx.resetStream('canvas')
      },
    },

    guess: {
      input: v.object({ text: v.string(40, { minLength: 1 }) }),
      run(state, ctx, payload) {
        const id = ctx.player.id
        if (state.phase !== 'drawing' || state.word === null) return
        if (id === state.drawerId || id in state.guessed) return
        if (normalizeGuess(payload.text) === normalizeGuess(WORDS[state.word]!)) {
          // 300 to 1000 points: the faster the guess, the more it is worth.
          const left = Math.max(0, state.endsAt - ctx.now) / DRAW_MS
          state.guessed[id] = 300 + Math.round(700 * left)
          ctx.emit('correct', { name: ctx.player.name }, 'host')
          endTurnIfEveryoneGuessed(state, ctx)
          return
        }
        state.lastGuess[id] = payload.text
        state.feed.push({ name: ctx.player.name, text: payload.text })
        if (state.feed.length > FEED_LENGTH) state.feed.shift()
      },
    },
  },

  timers: {
    autoChoose(state, ctx) {
      if (state.phase === 'choosing') beginDrawing(state, ctx, state.options[0]!)
    },
    timeUp(state, ctx) {
      if (state.phase === 'drawing') endTurn(state, ctx)
    },
    next(state, ctx) {
      state.turn++
      beginTurn(state, ctx)
    },
    finish(_state, ctx) {
      ctx.end()
    },
  },

  streams: { canvas: { to: 'host', max: MAX_SEGMENTS } },

  onPlayerJoin(state, _ctx, player) {
    state.scores[player.id] = 0
    state.order.push(player.id)
  },

  onPlayerLeave(state, ctx, player) {
    delete state.scores[player.id]
    delete state.guessed[player.id]
    delete state.lastGuess[player.id]
    if (state.phase === 'final' || state.phase === 'reveal') return
    if (player.id === state.drawerId) {
      // The drawer is gone: nobody can finish this picture.
      if (state.phase === 'drawing') endTurn(state, ctx)
      else {
        ctx.clearTimer('autoChoose')
        state.turn++
        beginTurn(state, ctx)
      }
      return
    }
    endTurnIfEveryoneGuessed(state, ctx)
  },

  views: {
    host(state, ctx) {
      if (state.phase === 'final') return { phase: 'final', scores: scoreboard(state, ctx.players) }
      const info = turnInfo(state, ctx)
      if (state.phase === 'choosing') return { phase: 'choosing', endsAt: state.endsAt, ...info }
      const word = WORDS[state.word ?? 0]!
      if (state.phase === 'reveal') return { phase: 'reveal', word, ...info }
      return {
        phase: 'drawing',
        endsAt: state.endsAt,
        hint: hintFor(word),
        guessed: ctx.players.filter((p) => p.id in state.guessed).map((p) => p.name),
        feed: state.feed,
        ...info,
      }
    },

    player(state, ctx, player) {
      const score = state.scores[player.id] ?? 0
      if (state.phase === 'final') {
        const rank = 1 + ctx.players.filter((p) => (state.scores[p.id] ?? 0) > score).length
        return { phase: 'final', score, rank, of: ctx.players.length }
      }
      const drawing = player.id === state.drawerId
      const drawer = nameOf(ctx.players, state.drawerId)
      if (state.phase === 'choosing') {
        return drawing
          ? { phase: 'choosing', role: 'draw', options: state.options.map((i) => WORDS[i]!), endsAt: state.endsAt }
          : { phase: 'choosing', role: 'guess', drawer }
      }
      const word = WORDS[state.word ?? 0]!
      if (state.phase === 'reveal') return { phase: 'reveal', word, gained: state.gained[player.id] ?? 0, score }
      return drawing
        ? { phase: 'drawing', role: 'draw', word, endsAt: state.endsAt }
        : {
            phase: 'drawing',
            role: 'guess',
            drawer,
            hint: hintFor(word),
            endsAt: state.endsAt,
            guessed: player.id in state.guessed,
            lastGuess: state.lastGuess[player.id] ?? null,
          }
    },
  },
})
