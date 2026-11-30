import { createTestSession } from '@tvgame/game/testing'
import type { TestSession } from '@tvgame/game/testing'
import { describe, expect, it } from 'vitest'
import type { ReactionContract } from './contract.ts'
import { FINAL_MS, GO_MS, reaction, RESULT_MS, ROUNDS, WAIT_MAX_MS, WAIT_MIN_MS } from './logic.ts'
import type { ReactionState } from './logic.ts'

type Game = TestSession<ReactionContract, ReactionState>

const start = (players: string[] = ['Ann', 'Bob', 'Cy']): Game => createTestSession(reaction, { players, seed: 1 })

/** Moves the fake clock to the moment the light turns green. */
function toGreen(t: Game): void {
  t.advance(t.session.nextWakeAt()! - t.now)
  expect(t.state.phase).toBe('go')
}

describe('reaction', () => {
  it('turns green after a random wait and tells no client when that will be', () => {
    const t = start()
    const startedAt = t.now
    expect(t.hostView()).toEqual({ phase: 'wait', round: 1, rounds: ROUNDS, tapped: 0, players: 3, tooEarly: [] })
    expect(t.playerView('Ann')).toEqual({ phase: 'play', round: 1, status: 'ready', ms: null, score: 0 })

    toGreen(t)
    expect(t.now - startedAt).toBeGreaterThanOrEqual(WAIT_MIN_MS)
    expect(t.now - startedAt).toBeLessThan(WAIT_MAX_MS)
    expect(t.hostView()).toMatchObject({ phase: 'go' })
    // Phones see no change at all when the light turns green.
    expect(t.playerView('Ann')).toEqual({ phase: 'play', round: 1, status: 'ready', ms: null, score: 0 })
  })

  it('ranks taps by speed and gives 3, 2 and 1 points', () => {
    const t = start()
    toGreen(t)
    t.advance(200)
    t.act('Bob', 'tap', { round: 1 })
    expect(t.playerView('Bob')).toMatchObject({ status: 'tapped', ms: 200 })
    expect(t.hostView()).toMatchObject({ phase: 'go', tapped: 1 })
    t.advance(100)
    t.act('Cy', 'tap', { round: 1 })
    t.advance(50)
    t.act('Ann', 'tap', { round: 1 })

    // Everyone has tapped, so the result comes at once.
    expect(t.hostView()).toEqual({
      phase: 'result',
      round: 1,
      rounds: ROUNDS,
      nextAt: t.now + RESULT_MS,
      results: [
        { name: 'Bob', ms: 200, tooEarly: false, points: 3 },
        { name: 'Cy', ms: 300, tooEarly: false, points: 2 },
        { name: 'Ann', ms: 350, tooEarly: false, points: 1 },
      ],
    })
    expect(t.playerView('Bob')).toEqual({ phase: 'result', round: 1, status: 'tapped', ms: 200, score: 3 })
  })

  it('puts a player who taps before green out for the round', () => {
    const t = start()
    t.act('Ann', 'tap', { round: 1 })
    expect(t.playerView('Ann')).toMatchObject({ status: 'tooEarly' })
    expect(t.hostView()).toMatchObject({ phase: 'wait', tooEarly: ['Ann'] })
    expect(t.events).toEqual([{ name: 'falseStart', data: { name: 'Ann' }, to: 'host' }])

    toGreen(t)
    t.act('Ann', 'tap', { round: 1 }) // no second chance
    t.act('Bob', 'tap', { round: 1 })
    t.act('Cy', 'tap', { round: 1 })
    const host = t.hostView()
    if (host.phase !== 'result') throw new Error('expected result')
    expect(host.results.map((r) => [r.name, r.tooEarly, r.points])).toEqual([
      ['Bob', false, 3],
      ['Cy', false, 2],
      ['Ann', true, 0],
    ])
  })

  it('ends the round at once when everybody was too early', () => {
    const t = start(['Ann', 'Bob'])
    t.act('Ann', 'tap', { round: 1 })
    t.act('Bob', 'tap', { round: 1 })
    const host = t.hostView()
    if (host.phase !== 'result') throw new Error('expected result')
    expect(host.results.every((r) => r.tooEarly && r.ms === null && r.points === 0)).toBe(true)
    // The green timer was cancelled: only the timer for the next round is pending.
    expect(t.session.nextWakeAt()).toBe(t.now + RESULT_MS)
  })

  it('closes the round after a while if somebody never taps, and does not wait for a disconnected player', () => {
    const t = start()
    toGreen(t)
    t.act('Ann', 'tap', { round: 1 })
    t.advance(GO_MS - 1)
    expect(t.state.phase).toBe('go')
    t.advance(1)
    const host = t.hostView()
    if (host.phase !== 'result') throw new Error('expected result')
    expect(host.results.map((r) => [r.name, r.ms === null])).toEqual([
      ['Ann', false],
      ['Bob', true],
      ['Cy', true],
    ])

    t.advance(RESULT_MS)
    t.setConnected('Cy', false)
    toGreen(t)
    t.act('Ann', 'tap', { round: 2 })
    t.act('Bob', 'tap', { round: 2 })
    expect(t.state.phase).toBe('result')
  })

  it('ignores a tap meant for an earlier round', () => {
    const t = start(['Ann', 'Bob'])
    toGreen(t)
    t.act('Ann', 'tap', { round: 1 })
    t.advance(GO_MS + RESULT_MS)
    expect(t.hostView()).toMatchObject({ phase: 'wait', round: 2 })
    // Bob's tap for round 1 arrives after round 2 started: it must not count as a false start.
    t.act('Bob', 'tap', { round: 1 })
    expect(t.playerView('Bob')).toMatchObject({ round: 2, status: 'ready' })
  })

  it('rejects malformed taps before they reach the game', () => {
    const t = start()
    t.actRaw('Ann', 'tap', {})
    t.actRaw('Ann', 'tap', { round: 0 })
    t.actRaw('Ann', 'tap', { round: '1' })
    t.actRaw('Ann', 'tap', null)
    expect(t.rejects.map((r) => r.reason)).toEqual(Array(4).fill('invalid-payload'))
    expect(t.playerView('Ann')).toMatchObject({ status: 'ready' })
  })

  it('plays five rounds, adds up the points and ends', () => {
    const t = start(['Ann', 'Bob'])
    for (let round = 1; round <= ROUNDS; round++) {
      toGreen(t)
      t.advance(150)
      t.act('Ann', 'tap', { round })
      t.advance(150)
      t.act('Bob', 'tap', { round })
      t.advance(RESULT_MS)
    }
    expect(t.hostView()).toEqual({
      phase: 'final',
      scores: [
        { name: 'Ann', score: ROUNDS * 3 },
        { name: 'Bob', score: ROUNDS * 2 },
      ],
    })
    expect(t.playerView('Ann')).toMatchObject({ phase: 'final', score: ROUNDS * 3 })
    t.advance(FINAL_MS)
    expect(t.ended).toBe(true)
    expect(t.faults).toEqual([])
  })

  it('lets a latecomer play, and moves on when the player it waited for leaves', () => {
    const t = start(['Ann', 'Bob'])
    t.join('Dee')
    expect(t.playerView('Dee')).toEqual({ phase: 'play', round: 1, status: 'ready', ms: null, score: 0 })
    toGreen(t)
    t.advance(100)
    t.act('Dee', 'tap', { round: 1 })
    t.advance(100)
    t.act('Ann', 'tap', { round: 1 })
    expect(t.state.phase).toBe('go') // still waiting for Bob
    t.leave('Bob')
    const host = t.hostView()
    if (host.phase !== 'result') throw new Error('expected result')
    expect(host.results.map((r) => r.name)).toEqual(['Dee', 'Ann'])
    expect(t.faults).toEqual([])
  })
})
