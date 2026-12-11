import { createTestSession } from '@tvgame/game/testing'
import type { TestSession } from '@tvgame/game/testing'
import { describe, expect, it } from 'vitest'
import { FLOOR_Y, fly, GATE_W, GRAVITY, HIT_R, MAX_FALL, slotX, SLOT_DX, TICK_MS, WORLD_W } from './contract.ts'
import type { FlapContract } from './contract.ts'
import {
  COUNTDOWN_MS,
  FINAL_MS,
  FIRST_GATE_X,
  flap,
  FLAP_SPEED,
  GAP_MIN,
  GAP_START,
  gapAt,
  GATE_SPACING,
  ROUND_OVER_MS,
  ROUNDS,
  SPEED_MAX,
  SPEED_START,
  speedAt,
  START_Y,
  UNITS_PER_METRE,
} from './logic.ts'
import type { FlapState } from './logic.ts'

type Game = TestSession<FlapContract, FlapState>

const start = (players: string[] = ['Ann', 'Bob']): Game => createTestSession(flap, { players, seed: 3 })
/** Starts a game and lets the countdown run out. */
function running(players?: string[]): Game {
  const t = start(players)
  t.advance(COUNTDOWN_MS)
  return t
}
/** Moves the clock from timer to timer until the game is in the given phase, and stops exactly there. */
function until(t: Game, phase: FlapState['phase']): void {
  while (t.state.phase !== phase) t.advance(t.session.nextWakeAt()! - t.now)
}
/** One server step. */
const tick = (t: Game): void => void t.advance(TICK_MS)
const bird = (t: Game, name: string) => t.state.birds.find((b) => b.id === t.players.find((p) => p.name === name)!.id)!
/** Test-only: holds a bird level at a height, as steady tapping would. */
function hold(t: Game, name: string, y: number): void {
  bird(t, name).y = y
  bird(t, name).vy = 0
}
/** Test-only: replaces the gates by one, with its left edge at x. */
function gateAt(t: Game, x: number, gapY: number, gap = GAP_START): void {
  t.state.gates = [{ k: t.state.spawned++, x, gapY, gap }]
}
/** Test-only: the opening the named bird has to fly through next. */
const nextGate = (t: Game, name: string) => t.state.gates.find((g) => g.x + GATE_W > bird(t, name).x - HIT_R)!
/** Flies the named birds through every opening for a number of steps; the others are left to fall. */
function flyOn(t: Game, names: string[], steps: number): void {
  for (let i = 0; i < steps && t.state.phase === 'running'; i++) {
    for (const name of names) if (bird(t, name).alive) hold(t, name, nextGate(t, name).gapY)
    tick(t)
  }
}

describe('flap: setup and flight', () => {
  it('lines the birds up next to each other and shows their names to the TV', () => {
    const t = start(['Ann', 'Bob', 'Cy'])
    expect(t.state.phase).toBe('countdown')
    expect(t.state.birds.map((b) => [b.x, b.y])).toEqual([
      [slotX(1), START_Y],
      [slotX(1) + SLOT_DX, START_Y],
      [slotX(1) + 2 * SLOT_DX, START_Y],
    ])

    const host = t.hostView()
    expect(host).toMatchObject({ phase: 'countdown', round: 1, rounds: ROUNDS, startsAt: t.now + COUNTDOWN_MS, speed: 0, winner: null })
    expect(host.birds.map((b) => [b.name, b.n, b.alive, b.x, b.score])).toEqual([
      ['Ann', 1, true, slotX(1), 0],
      ['Bob', 2, true, slotX(2), 0],
      ['Cy', 3, true, slotX(3), 0],
    ])
    // One gate waits off screen: left edge, middle of the opening, height of the opening.
    expect(host.gates).toHaveLength(3)
    expect(host.gates[0]).toBe(FIRST_GATE_X)
    expect(host.gates[2]).toBe(GAP_START)
    expect(t.playerView('Bob')).toMatchObject({ n: 2, onBoard: true, alive: true, score: 0, flown: null, of: 3 })
    expect(t.faults).toEqual([])
  })

  it('keeps eight birds on the screen with room to see a gate coming', () => {
    expect(slotX(8)).toBeLessThan(WORLD_W / 2 + 20)
  })

  it('holds still during the countdown and ignores taps, then starts everyone with a free jump', () => {
    const t = start()
    t.act('Ann', 'flap')
    const sent = t.advance(COUNTDOWN_MS - 1)
    expect(sent.filter((o) => o.kind === 'view')).toEqual([])
    expect(bird(t, 'Ann')).toMatchObject({ y: START_Y, vy: 0, flap: false })

    t.advance(1)
    expect(t.state.phase).toBe('running')
    expect(bird(t, 'Ann').vy).toBe(-FLAP_SPEED)
    tick(t)
    expect(bird(t, 'Ann').y).toBeLessThan(START_Y)
    expect(t.hostView()).toMatchObject({ phase: 'running', speed: speedAt(1), at: t.now })
  })

  it('falls under gravity, and a tap turns the fall into a jump at the next step', () => {
    const t = running()
    hold(t, 'Ann', 200)
    tick(t)
    const [y, vy] = fly(200, 0, TICK_MS / 1000)
    expect(bird(t, 'Ann')).toMatchObject({ y, vy })
    expect(vy).toBeCloseTo((GRAVITY * TICK_MS) / 1000)

    t.act('Ann', 'flap')
    // Nothing changes until the step, so the TV never has to correct a position it already drew.
    expect(bird(t, 'Ann')).toMatchObject({ y, vy })
    tick(t)
    expect(bird(t, 'Ann').vy).toBe(-FLAP_SPEED)
    const top = bird(t, 'Ann').y
    tick(t)
    expect(bird(t, 'Ann').y).toBeLessThan(top)
    expect(t.rejects).toEqual([])
  })

  it('never falls faster than the limit, and bumps its head on the top of the sky', () => {
    expect(fly(0, MAX_FALL - 1, 1)[1]).toBe(MAX_FALL)
    const t = running()
    hold(t, 'Ann', HIT_R + 1)
    bird(t, 'Ann').vy = -FLAP_SPEED
    tick(t)
    expect(bird(t, 'Ann')).toMatchObject({ y: HIT_R, vy: 0, alive: true })
  })

  it('scrolls the gates and adds new ones at a fixed distance, each opening inside the sky', () => {
    const t = running(['Ann'])
    tick(t)
    expect(t.state.gates[0]!.x).toBeCloseTo(FIRST_GATE_X - (speedAt(1) * TICK_MS) / 1000)
    flyOn(t, ['Ann'], 60)
    expect(t.state.gates.length).toBeGreaterThan(1)
    expect(t.state.gates[1]!.x - t.state.gates[0]!.x).toBeCloseTo(GATE_SPACING)
    for (const gate of t.state.gates) {
      expect(gate.gap).toBe(gapAt(gate.k))
      expect(gate.gapY - gate.gap / 2).toBeGreaterThan(0)
      expect(gate.gapY + gate.gap / 2).toBeLessThan(FLOOR_Y)
    }
  })
})

describe('flap: getting harder', () => {
  it('speeds up and narrows the openings with every gate, down to an opening hardly wider than a bird', () => {
    expect(speedAt(0)).toBe(SPEED_START)
    expect(speedAt(1)).toBeGreaterThan(SPEED_START)
    expect(speedAt(10_000)).toBe(SPEED_MAX)
    expect(gapAt(0)).toBe(GAP_START)
    expect(gapAt(1)).toBeLessThan(GAP_START)
    expect(gapAt(10_000)).toBe(GAP_MIN)
    // Still possible in principle, so a crash is always the player's own: but with a hair of room to spare.
    expect(GAP_MIN).toBeGreaterThan(HIT_R * 2)
    expect(GAP_MIN).toBeLessThan(HIT_R * 4)
  })

  it('reaches full difficulty within 50 seconds of flying', () => {
    const t = running(['Ann'])
    flyOn(t, ['Ann'], 50_000 / TICK_MS)
    expect(t.state.phase).toBe('running')
    expect(speedAt(t.state.spawned)).toBe(SPEED_MAX)
    expect(t.state.gates[t.state.gates.length - 1]!.gap).toBe(GAP_MIN)
    expect(t.faults).toEqual([])
  })
})

describe('flap: crashes, distance and rounds', () => {
  it('counts the distance flown, in metres, while a bird is in the air', () => {
    const t = running(['Ann'])
    flyOn(t, ['Ann'], 40)
    expect(bird(t, 'Ann').flown).toBe(t.state.dist)
    expect(t.state.dist).toBeGreaterThan(UNITS_PER_METRE * 20)
    expect(t.hostView().birds[0]!.score).toBe(Math.floor(t.state.dist / UNITS_PER_METRE))
    // The phone hears the distance at the crash, not on the way there.
    expect(t.playerView('Ann')).toMatchObject({ alive: true, score: 0, flown: null })
  })

  it('crashes a bird that hits a gate above or below the opening, and carries it off with the world', () => {
    for (const y of [200 - GAP_START / 2 - 5, 200 + GAP_START / 2 + 5]) {
      const t = running(['Ann', 'Bob', 'Cy'])
      gateAt(t, slotX(1) - 20, 200)
      hold(t, 'Ann', y)
      hold(t, 'Bob', 200)
      hold(t, 'Cy', 200)
      tick(t)
      expect(bird(t, 'Ann').alive).toBe(false)
      expect(bird(t, 'Bob').alive).toBe(true)
      expect(t.events).toEqual([{ name: 'crash', data: { n: 1 }, to: 'all' }])
      const flown = Math.floor(t.state.dist / UNITS_PER_METRE)
      expect(t.playerView('Ann')).toMatchObject({ alive: false, score: flown, flown })

      const x = bird(t, 'Ann').x
      t.act('Ann', 'flap')
      hold(t, 'Bob', 200)
      hold(t, 'Cy', 200)
      tick(t)
      expect(bird(t, 'Ann').x).toBeLessThan(x)
      expect(bird(t, 'Ann').vy).toBeGreaterThan(0)
      // The crashed bird's distance stays where it was; the others keep counting.
      expect(t.playerView('Ann').flown).toBe(flown)
      expect(bird(t, 'Bob').flown).toBeGreaterThan(bird(t, 'Ann').flown)
      expect(t.state.phase).toBe('running')
    }
  })

  it('judges a narrow opening by its own height', () => {
    const t = running(['Ann', 'Bob'])
    gateAt(t, slotX(1) - 20, 200, GAP_MIN)
    t.state.gates.push({ k: 99, x: slotX(2) - 20, gapY: 200, gap: GAP_START })
    hold(t, 'Ann', 200 + GAP_MIN / 2)
    hold(t, 'Bob', 200 + GAP_MIN / 2)
    tick(t)
    expect(bird(t, 'Ann').alive).toBe(false)
    expect(bird(t, 'Bob').alive).toBe(true)
  })

  it('lets the last bird fly on alone until it crashes too, and only then ends the round', () => {
    const t = running()
    // Bob never taps and drops to the ground. Ann flies on.
    flyOn(t, ['Ann'], 40)
    expect(bird(t, 'Bob')).toMatchObject({ alive: false, y: FLOOR_Y - HIT_R })
    expect(t.state.phase).toBe('running')
    const bobFlew = bird(t, 'Bob').flown
    flyOn(t, ['Ann'], 100)
    expect(t.state.phase).toBe('running')
    expect(bird(t, 'Ann').flown).toBeGreaterThan(bobFlew + 800)

    // Ann stops tapping.
    until(t, 'roundOver')
    expect(bird(t, 'Ann').alive).toBe(false)
    expect(t.hostView()).toMatchObject({ phase: 'roundOver', winner: 'Ann', speed: 0 })
    const annMetres = Math.floor(bird(t, 'Ann').flown / UNITS_PER_METRE)
    expect(t.playerView('Ann')).toMatchObject({ alive: false, score: annMetres, flown: annMetres, rank: 1 })
    expect(t.playerView('Bob')).toMatchObject({ alive: false, flown: Math.floor(bobFlew / UNITS_PER_METRE), rank: 2 })
  })

  it('lets a bird that crashed in the air fall to the ground after the round ended, then sends nothing more', () => {
    const t = running(['Ann'])
    gateAt(t, slotX(1) - 20, 300)
    hold(t, 'Ann', 100)
    tick(t)
    expect(t.state.phase).toBe('roundOver')
    expect(t.hostView().winner).toBeNull()
    expect(bird(t, 'Ann').y).toBeLessThan(FLOOR_Y - HIT_R)
    const x = bird(t, 'Ann').x
    t.advance(2_000)
    expect(bird(t, 'Ann')).toMatchObject({ x, y: FLOOR_Y - HIT_R, vy: 0 })
    const sent = t.advance(ROUND_OVER_MS - 2_000 - 1)
    expect(sent.filter((o) => o.kind === 'view')).toEqual([])
    t.advance(1)
    expect(t.state).toMatchObject({ phase: 'countdown', round: 2 })
    expect(bird(t, 'Ann')).toMatchObject({ alive: true, y: START_Y, x: slotX(1), flown: 0 })
  })

  it('names nobody when the furthest distance is shared', () => {
    const t = running()
    until(t, 'roundOver')
    expect(bird(t, 'Ann').flown).toBe(bird(t, 'Bob').flown)
    expect(t.hostView().winner).toBeNull()
  })

  it('adds the distance up over three rounds, shows the totals and ends', () => {
    const t = start()
    const flown = { Ann: 0, Bob: 0 }
    for (let round = 1; round <= ROUNDS; round++) {
      expect(t.state.round).toBe(round)
      until(t, 'running')
      // Bob flies a little further every round; Ann drops at once.
      flyOn(t, ['Bob'], 30 * round)
      until(t, 'roundOver')
      flown.Ann += bird(t, 'Ann').flown
      flown.Bob += bird(t, 'Bob').flown
      // Totals stay the same from the crash, through the pause, into the next round.
      expect(t.hostView().birds.map((b) => b.score)).toEqual([Math.floor(flown.Ann / UNITS_PER_METRE), Math.floor(flown.Bob / UNITS_PER_METRE)])
      until(t, round < ROUNDS ? 'countdown' : 'final')
      expect(t.hostView().birds.map((b) => b.score)).toEqual([Math.floor(flown.Ann / UNITS_PER_METRE), Math.floor(flown.Bob / UNITS_PER_METRE)])
    }
    expect(t.hostView()).toMatchObject({ phase: 'final', gates: [] })
    expect(flown.Bob).toBeGreaterThan(flown.Ann * 3)
    expect(t.playerView('Bob')).toMatchObject({ phase: 'final', rank: 1, of: 2, score: Math.floor(flown.Bob / UNITS_PER_METRE) })
    expect(t.playerView('Ann')).toMatchObject({ phase: 'final', rank: 2, score: Math.floor(flown.Ann / UNITS_PER_METRE) })
    t.advance(FINAL_MS)
    expect(t.ended).toBe(true)
    expect(t.faults).toEqual([])
  })
})

describe('flap: players coming and going', () => {
  it('gives a late joiner a place in the row from the next round on', () => {
    const t = running()
    t.join('Cy')
    expect(t.playerView('Cy')).toMatchObject({ n: 3, onBoard: false, alive: false, score: 0, flown: null })
    expect(t.hostView().birds.map((b) => [b.name, b.onBoard])).toEqual([
      ['Ann', true],
      ['Bob', true],
      ['Cy', false],
    ])
    t.act('Cy', 'flap')
    until(t, 'roundOver')
    until(t, 'countdown')
    expect(bird(t, 'Cy')).toMatchObject({ x: slotX(3), alive: true })
    expect(t.faults).toEqual([])
  })

  it('ends the round when the last bird flying belongs to a player who leaves, and frees the marker', () => {
    const t = running(['Ann', 'Bob', 'Cy'])
    flyOn(t, ['Bob'], 40)
    expect(t.state.birds.filter((b) => b.alive)).toHaveLength(1)
    t.leave('Bob')
    expect(t.hostView().birds.map((b) => b.name)).toEqual(['Ann', 'Cy'])
    expect(t.hostView().phase).toBe('roundOver')
    expect(t.join('Dee').name).toBe('Dee')
    expect(t.playerView('Dee').n).toBe(2)
    expect(t.faults).toEqual([])
  })
})
