import { defineGame, v } from '@tvgame/game'
import type { GameContext, Player } from '@tvgame/game'
import { FLOOR_Y, fly, GATE_W, HIT_R, MAX_BIRDS, slotX, TICK_MS, WORLD_W } from './contract.ts'
import type { BirdInfo, FlapContract, FlapPhase } from './contract.ts'

export const ROUNDS = 3
export const COUNTDOWN_MS = 3_000
export const ROUND_OVER_MS = 5_000
export const FINAL_MS = 30_000
/** Upward speed right after a flap, in units per second. */
export const FLAP_SPEED = 330
/**
 * A round gets harder with every gate, so that it always ends: the world scrolls faster, from the first value up to
 * the second (units per second), and the openings get smaller, from GAP_START down to GAP_MIN. An opening of GAP_MIN
 * leaves a bird a few units of room at full speed; nobody keeps that up for long.
 */
export const SPEED_START = 150
export const SPEED_MAX = 320
export const SPEED_PER_GATE = 6
export const GAP_START = 150
export const GAP_MIN = 40
export const GAP_SHRINK_PER_GATE = 3
/** Distance from one gate's left edge to the next. */
export const GATE_SPACING = 300
export const FIRST_GATE_X = WORLD_W + 60
/** The score is the distance flown, in metres, added up over the rounds. This many world units make a metre. */
export const UNITS_PER_METRE = 10
export const START_Y = 220

/** An opening stays this far from the top and the ground, and its middle moves at most MAX_GAP_SHIFT between gates. */
const GAP_MARGIN = 30
const MAX_GAP_SHIFT = 130
const DT = TICK_MS / 1000

interface Bird {
  id: string
  n: number
  x: number
  y: number
  vy: number
  alive: boolean
  /** A tap arrived since the last step. */
  flap: boolean
  /** Distance flown this round, in world units. Stops counting at the crash. */
  flown: number
}

interface Gate {
  /** Counts up from 0 within a round. */
  k: number
  /** Left edge. */
  x: number
  /** Middle of the opening. */
  gapY: number
  /** Height of the opening. */
  gap: number
}

export interface FlapState {
  phase: FlapPhase
  round: number
  startsAt: number
  /** Server time of the last step. */
  at: number
  /** Distance scrolled in the current round. */
  dist: number
  /** Gates made in the current round. */
  spawned: number
  birds: Bird[]
  gates: Gate[]
  /** Distance flown in the rounds already finished, in world units, per player. */
  scores: Record<string, number>
  /** Marker number per player; stable for the whole game. */
  markers: Record<string, number>
  winner: string | null
}

type Ctx = GameContext<FlapContract>

/** Views carry one decimal: plenty for drawing, and it keeps 20 messages a second small. */
const round1 = (value: number): number => Math.round(value * 10) / 10

export function speedAt(spawned: number): number {
  return Math.min(SPEED_MAX, SPEED_START + spawned * SPEED_PER_GATE)
}

/** Height of the opening in gate number k of a round, counting from 0. */
export function gapAt(k: number): number {
  return Math.max(GAP_MIN, GAP_START - k * GAP_SHRINK_PER_GATE)
}

const metres = (units: number): number => Math.floor(units / UNITS_PER_METRE)

function freeMarker(state: FlapState): number {
  const used = Object.values(state.markers)
  for (let n = 1; n <= MAX_BIRDS; n++) if (!used.includes(n)) return n
  return 0
}

function addGate(state: FlapState, ctx: Ctx, x: number): void {
  const last = state.gates[state.gates.length - 1]
  const from = last ? last.gapY : START_Y
  const gap = gapAt(state.spawned)
  const low = Math.max(gap / 2 + GAP_MARGIN, from - MAX_GAP_SHIFT)
  const high = Math.min(FLOOR_Y - gap / 2 - GAP_MARGIN, from + MAX_GAP_SHIFT)
  state.gates.push({ k: state.spawned++, x, gapY: low + ctx.randomInt(high - low + 1), gap })
}

function beginRound(state: FlapState, ctx: Ctx): void {
  state.round++
  state.phase = 'countdown'
  state.dist = 0
  state.spawned = 0
  state.winner = null
  state.gates = []
  state.birds = []
  for (const player of ctx.players) {
    const n = state.markers[player.id]
    if (!n) continue
    state.birds.push({ id: player.id, n, x: slotX(n), y: START_Y, vy: 0, alive: true, flap: false, flown: 0 })
  }
  addGate(state, ctx, FIRST_GATE_X)
  state.at = ctx.now
  state.startsAt = ctx.now + COUNTDOWN_MS
  ctx.setTimer('go', COUNTDOWN_MS)
}

/** The round runs until every bird is down: the last one flying keeps going for as long as it can. */
function roundIsOver(state: FlapState): boolean {
  return !state.birds.some((bird) => bird.alive)
}

function endRound(state: FlapState, ctx: Ctx): void {
  // Named on the TV: the bird that flew furthest, if there was more than one and it did not share the distance.
  const furthest = Math.max(0, ...state.birds.map((bird) => bird.flown))
  const best = state.birds.filter((bird) => bird.flown === furthest)
  state.winner = state.birds.length > 1 && best.length === 1 ? best[0]!.id : null
  state.phase = 'roundOver'
  ctx.setTimer('nextRound', ROUND_OVER_MS)
}

/** Adds the round's distances to the totals. Called once per round, when its birds leave the board. */
function bankRound(state: FlapState): void {
  for (const bird of state.birds) state.scores[bird.id] = (state.scores[bird.id] ?? 0) + bird.flown
  state.birds = []
}

/** A player's total so far, in world units: the finished rounds plus the round being flown. */
function totalOf(state: FlapState, id: string): number {
  return (state.scores[id] ?? 0) + (state.birds.find((bird) => bird.id === id)?.flown ?? 0)
}

function hitsGate(bird: Bird, gate: Gate): boolean {
  if (bird.x + HIT_R <= gate.x || bird.x - HIT_R >= gate.x + GATE_W) return false
  return bird.y - HIT_R < gate.gapY - gate.gap / 2 || bird.y + HIT_R > gate.gapY + gate.gap / 2
}

/** A bird that is out drops to the ground and, while the world scrolls, is carried off to the left with it. */
function dropDead(bird: Bird, scrolled: number): void {
  bird.x = Math.max(-100, bird.x - scrolled)
  const [y, vy] = fly(bird.y, bird.vy, DT)
  const landed = y >= FLOOR_Y - HIT_R
  bird.y = landed ? FLOOR_Y - HIT_R : y
  bird.vy = landed ? 0 : vy
}

/** One step of the world and every bird. */
function step(state: FlapState, ctx: Ctx): void {
  const scrolled = speedAt(state.spawned) * DT
  state.dist += scrolled
  for (const gate of state.gates) gate.x -= scrolled
  state.gates = state.gates.filter((gate) => gate.x + GATE_W > -20)
  const last = state.gates[state.gates.length - 1]
  if (!last) addGate(state, ctx, FIRST_GATE_X)
  else if (last.x + GATE_SPACING <= FIRST_GATE_X) addGate(state, ctx, last.x + GATE_SPACING)

  for (const bird of state.birds) {
    if (!bird.alive) {
      dropDead(bird, scrolled)
      continue
    }
    const [y, vy] = fly(bird.y, bird.vy, DT)
    bird.y = y
    bird.vy = vy
    bird.flown = state.dist
    // The sky has a lid: a bird bumps its head and falls again.
    if (bird.y < HIT_R) {
      bird.y = HIT_R
      bird.vy = Math.max(0, bird.vy)
    }
    if (bird.y + HIT_R >= FLOOR_Y || state.gates.some((gate) => hitsGate(bird, gate))) {
      bird.alive = false
      bird.flap = false
      bird.vy = Math.max(0, bird.vy)
      bird.y = Math.min(bird.y, FLOOR_Y - HIT_R)
      ctx.emit('crash', { n: bird.n })
      continue
    }
    // A tap counts from this step on, so the TV sees the jump start exactly here.
    if (bird.flap) {
      bird.flap = false
      bird.vy = -FLAP_SPEED
    }
  }

  if (roundIsOver(state)) endRound(state, ctx)
}

function rankOf(state: FlapState, players: readonly Player[], id: string): number {
  const mine = metres(totalOf(state, id))
  return 1 + players.filter((p) => metres(totalOf(state, p.id)) > mine).length
}

export const flap = defineGame<FlapContract, FlapState>({
  id: 'flap',
  name: 'Flap',
  players: { min: 1, max: MAX_BIRDS },
  lateJoin: true,

  setup(ctx) {
    const scores: Record<string, number> = {}
    const markers: Record<string, number> = {}
    ctx.players.forEach((player, index) => {
      scores[player.id] = 0
      markers[player.id] = index + 1
    })
    return { phase: 'countdown', round: 0, startsAt: ctx.now, at: ctx.now, dist: 0, spawned: 0, birds: [], gates: [], scores, markers, winner: null }
  },

  start(state, ctx) {
    beginRound(state, ctx)
  },

  actions: {
    flap: {
      input: v.none(),
      run(state, ctx) {
        if (state.phase !== 'running') return
        const bird = state.birds.find((b) => b.id === ctx.player.id)
        if (bird && bird.alive) bird.flap = true
      },
    },
  },

  timers: {
    go(state, ctx) {
      state.phase = 'running'
      state.at = ctx.now
      // Everyone starts with a free jump, so nobody drops before the first tap.
      for (const bird of state.birds) bird.vy = -FLAP_SPEED
      ctx.setTimer('tick', TICK_MS)
    },
    tick(state, ctx) {
      if (state.phase === 'running') {
        state.at = ctx.now
        step(state, ctx)
        ctx.setTimer('tick', TICK_MS)
        return
      }
      // After the round the world stands still; keep stepping only until every crashed bird has landed.
      if (state.phase !== 'roundOver') return
      const falling = state.birds.filter((bird) => !bird.alive && bird.y < FLOOR_Y - HIT_R)
      if (falling.length === 0) return
      state.at = ctx.now
      for (const bird of falling) dropDead(bird, 0)
      ctx.setTimer('tick', TICK_MS)
    },
    nextRound(state, ctx) {
      ctx.clearTimer('tick')
      bankRound(state)
      if (state.round < ROUNDS) {
        beginRound(state, ctx)
        return
      }
      state.phase = 'final'
      state.gates = []
      ctx.setTimer('finish', FINAL_MS)
    },
    finish(_state, ctx) {
      ctx.end()
    },
  },

  /** A late joiner gets a marker now and a bird when the next round starts. */
  onPlayerJoin(state, _ctx, player) {
    state.scores[player.id] = 0
    const n = freeMarker(state)
    if (n > 0) state.markers[player.id] = n
  },

  onPlayerLeave(state, ctx, player) {
    delete state.scores[player.id]
    delete state.markers[player.id]
    const wasOnBoard = state.birds.some((bird) => bird.id === player.id)
    state.birds = state.birds.filter((bird) => bird.id !== player.id)
    // If the bird that left was the last one flying, the round is over for everyone.
    if (wasOnBoard && state.phase === 'running' && roundIsOver(state)) endRound(state, ctx)
  },

  views: {
    host(state, ctx) {
      const birds: BirdInfo[] = ctx.players
        .filter((player) => state.markers[player.id])
        .map((player) => {
          const n = state.markers[player.id]!
          const bird = state.birds.find((b) => b.id === player.id)
          return {
            id: player.id,
            name: player.name,
            n,
            onBoard: bird !== undefined,
            alive: bird?.alive ?? false,
            score: metres(totalOf(state, player.id)),
            x: round1(bird?.x ?? slotX(n)),
            y: round1(bird?.y ?? START_Y),
            vy: round1(bird?.vy ?? 0),
          }
        })
      const gates: number[] = []
      for (const gate of state.gates) gates.push(round1(gate.x), gate.gapY, gate.gap)
      const winner = state.winner ? (ctx.players.find((p) => p.id === state.winner)?.name ?? null) : null
      return {
        phase: state.phase,
        round: state.round,
        rounds: ROUNDS,
        startsAt: state.startsAt,
        at: state.at,
        speed: state.phase === 'running' ? speedAt(state.spawned) : 0,
        dist: round1(state.dist),
        birds,
        gates,
        winner,
      }
    },

    player(state, ctx, player) {
      const bird = state.birds.find((b) => b.id === player.id)
      return {
        phase: state.phase,
        n: state.markers[player.id] ?? 0,
        onBoard: bird !== undefined,
        alive: bird?.alive ?? false,
        // While the bird flies its distance grows with every step. The phone is told the result at the crash,
        // not twenty times a second on the way there; the running count is on the TV.
        score: metres((state.scores[player.id] ?? 0) + (bird && !bird.alive ? bird.flown : 0)),
        flown: bird && !bird.alive ? metres(bird.flown) : null,
        rank: rankOf(state, ctx.players, player.id),
        of: ctx.players.length,
        startsAt: state.startsAt,
      }
    },
  },
})
