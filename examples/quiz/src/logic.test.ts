import { createTestSession } from '@tvgame/game/testing'
import type { TestSession } from '@tvgame/game/testing'
import { describe, expect, it } from 'vitest'
import type { QuizContract } from './contract.ts'
import { FINAL_MS, QUESTION_MS, quiz, REVEAL_MS, ROUNDS } from './logic.ts'
import type { QuizState } from './logic.ts'
import { QUESTIONS } from './questions.ts'

type Quiz = TestSession<QuizContract, QuizState>

const start = (players: string[] = ['Ann', 'Bob', 'Cy']): Quiz => createTestSession(quiz, { players, seed: 42 })
const correctNow = (t: Quiz): number => QUESTIONS[t.state.order[t.state.index]!]!.correct
const wrongNow = (t: Quiz): number => (correctNow(t) + 1) % 4

describe('quiz', () => {
  it('asks ROUNDS different questions and never shows the answer before the reveal', () => {
    const t = start()
    expect(t.state.order).toHaveLength(ROUNDS)
    expect(new Set(t.state.order).size).toBe(ROUNDS)

    const host = t.hostView()
    expect(host.phase).toBe('question')
    expect(host).not.toHaveProperty('correct')
    expect(t.playerView('Ann')).not.toHaveProperty('correct')
    expect(t.playerView('Ann')).toMatchObject({ phase: 'question', index: 0, picked: null, endsAt: t.now + QUESTION_MS })
    // Nothing a client receives during the question phase may reveal which choice is right.
    const sent = t.outputs.flatMap((o) => (o.kind === 'view' ? [o.json] : [])).join('')
    expect(sent).not.toContain('"correct"')
  })

  it('scores right answers by speed, wrong and missing answers get nothing', () => {
    const t = start()
    t.act('Ann', 'answer', { q: 0, choice: correctNow(t) })
    t.advance(QUESTION_MS / 2)
    t.act('Bob', 'answer', { q: 0, choice: correctNow(t) })
    t.advance(QUESTION_MS / 2)
    const host = t.hostView()
    if (host.phase !== 'reveal') throw new Error('expected reveal')
    expect(host.correct).toBe(correctNow(t))
    expect(host.scores.map((s) => [s.name, s.gained])).toEqual([
      ['Ann', 1000],
      ['Bob', 750],
      ['Cy', 0],
    ])
    expect(host.counts.reduce((a, b) => a + b, 0)).toBe(2)
    expect(t.playerView('Cy')).toMatchObject({ phase: 'reveal', picked: null, gained: 0, score: 0 })
    expect(t.playerView('Bob')).toMatchObject({ picked: correctNow(t), gained: 750, score: 750 })
  })

  it('reveals as soon as every connected player has answered', () => {
    const t = start()
    t.setConnected('Cy', false)
    t.act('Ann', 'answer', { q: 0, choice: wrongNow(t) })
    expect(t.hostView()).toMatchObject({ phase: 'question', answered: 1, players: 3 })
    t.act('Bob', 'answer', { q: 0, choice: wrongNow(t) })
    expect(t.hostView().phase).toBe('reveal')
    // The question timer was cancelled: only the "next" timer is pending.
    expect(t.session.nextWakeAt()).toBe(t.now + REVEAL_MS)
  })

  it('ignores a second answer and an answer meant for an earlier question', () => {
    const t = start(['Ann', 'Bob'])
    t.act('Ann', 'answer', { q: 0, choice: wrongNow(t) })
    t.act('Ann', 'answer', { q: 0, choice: correctNow(t) })
    expect(t.playerView('Ann')).toMatchObject({ picked: wrongNow(t) })
    t.advance(QUESTION_MS + REVEAL_MS)
    expect(t.hostView()).toMatchObject({ phase: 'question', index: 1 })

    // Bob's tap for question 0 arrives after question 1 started.
    t.act('Bob', 'answer', { q: 0, choice: correctNow(t) })
    expect(t.playerView('Bob')).toMatchObject({ phase: 'question', index: 1, picked: null })
    t.act('Bob', 'answer', { q: 1, choice: correctNow(t) })
    expect(t.playerView('Bob')).toMatchObject({ picked: correctNow(t) })
  })

  it('rejects malformed answers before they reach the game', () => {
    const t = start()
    t.actRaw('Ann', 'answer', { q: 0, choice: 4 })
    t.actRaw('Ann', 'answer', { q: 0 })
    t.actRaw('Ann', 'answer', { q: '0', choice: 1 })
    t.actRaw('Ann', 'answer', 'A')
    expect(t.rejects.map((r) => r.reason)).toEqual(Array(4).fill('invalid-payload'))
    expect(t.hostView()).toMatchObject({ answered: 0 })
  })

  it('runs to a final ranking and then ends', () => {
    const t = start(['Ann', 'Bob'])
    for (let round = 0; round < ROUNDS; round++) {
      expect(t.hostView()).toMatchObject({ phase: 'question', index: round })
      t.act('Ann', 'answer', { q: round, choice: correctNow(t) })
      t.act('Bob', 'answer', { q: round, choice: wrongNow(t) })
      expect(t.hostView().phase).toBe('reveal')
      t.advance(REVEAL_MS)
    }
    const final = t.hostView()
    if (final.phase !== 'final') throw new Error('expected final')
    expect(final.scores.map((s) => [s.name, s.score])).toEqual([
      ['Ann', ROUNDS * 1000],
      ['Bob', 0],
    ])
    expect(t.playerView('Ann')).toEqual({ phase: 'final', score: ROUNDS * 1000, rank: 1, of: 2 })
    expect(t.playerView('Bob')).toEqual({ phase: 'final', score: 0, rank: 2, of: 2 })
    expect(t.ended).toBe(false)
    t.advance(FINAL_MS)
    expect(t.ended).toBe(true)
    expect(t.faults).toEqual([])
  })

  it('lets a late joiner play and copes with a player leaving mid-question', () => {
    const t = start(['Ann', 'Bob'])
    const dee = t.join('Dee')
    expect(t.playerView('Dee')).toMatchObject({ phase: 'question', picked: null })
    t.act('Dee', 'answer', { q: 0, choice: correctNow(t) })
    t.act('Ann', 'answer', { q: 0, choice: wrongNow(t) })
    expect(t.hostView()).toMatchObject({ phase: 'question', answered: 2, players: 3 })
    t.leave('Bob')
    const host = t.hostView()
    if (host.phase !== 'reveal') throw new Error('expected reveal once the only waiting player left')
    expect(host.scores.map((s) => s.name)).toEqual(['Dee', 'Ann'])
    expect(host.scores[0]!.id).toBe(dee.id)
    expect(t.faults).toEqual([])
  })
})
