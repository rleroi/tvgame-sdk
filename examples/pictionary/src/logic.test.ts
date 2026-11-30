import { createTestSession } from '@tvgame/game/testing'
import type { TestSession } from '@tvgame/game/testing'
import { describe, expect, it } from 'vitest'
import type { PicContract } from './contract.ts'
import { CHOOSE_MS, DRAW_MS, FINAL_MS, hintFor, MAX_SEGMENTS, normalizeGuess, pictionary, REVEAL_MS } from './logic.ts'
import type { PicState } from './logic.ts'
import { WORDS } from './words.ts'

type Pic = TestSession<PicContract, PicState>

const start = (players: string[] = ['Ann', 'Bob', 'Cy']): Pic => createTestSession(pictionary, { players, seed: 5 })
const drawerOf = (t: Pic): string => t.players.find((p) => p.id === t.state.drawerId)!.name
const guessersOf = (t: Pic): string[] => t.players.filter((p) => p.id !== t.state.drawerId).map((p) => p.name)
const wordOf = (t: Pic): string => WORDS[t.state.word!]!
const sentViews = (t: Pic, role: 'host' | string): string =>
  t.outputs.flatMap((o) => (o.kind === 'view' && (o.to.role === 'host' ? 'host' : o.to.id) === role ? [o.json] : [])).join('\n')

/** Advances to the drawing phase of the current turn and returns the word. */
function toDrawing(t: Pic, pick = 1): string {
  t.act(drawerOf(t), 'choose', { index: pick })
  return wordOf(t)
}

describe('pictionary', () => {
  it('offers three words to the drawer only', () => {
    const t = start()
    const drawer = drawerOf(t)
    const view = t.playerView(drawer)
    if (view.phase !== 'choosing' || view.role !== 'draw') throw new Error('drawer should be choosing')
    expect(view.options).toHaveLength(3)
    expect(new Set(view.options).size).toBe(3)
    for (const guesser of guessersOf(t)) {
      expect(t.playerView(guesser)).toEqual({ phase: 'choosing', role: 'guess', drawer })
    }
    expect(t.hostView()).toMatchObject({ phase: 'choosing', drawer, turn: 1, turns: 3 })
    expect(t.hostView()).not.toHaveProperty('options')
  })

  it('shows the word to the drawer and only blanks to everyone else until the reveal', () => {
    const t = start()
    const drawer = t.state.drawerId
    const word = toDrawing(t)
    expect(t.playerView(drawerOf(t))).toMatchObject({ phase: 'drawing', role: 'draw', word })
    const host = t.hostView()
    if (host.phase !== 'drawing') throw new Error('expected drawing')
    expect(host.hint).toBe(hintFor(word))
    expect(host.hint).not.toMatch(/[a-z]/i)

    // Nothing sent to the TV or to a guesser so far may contain the word, or any offered word.
    const offered = t.state.options.map((i) => WORDS[i]!)
    for (const receiver of ['host', ...t.players.filter((p) => p.id !== drawer).map((p) => p.id)]) {
      for (const secret of offered) expect(sentViews(t, receiver), `${receiver} must not see "${secret}"`).not.toContain(`"${secret}"`)
    }

    t.advance(DRAW_MS)
    expect(t.hostView()).toMatchObject({ phase: 'reveal', word })
    for (const player of t.players) expect(t.playerView(player.name)).toMatchObject({ phase: 'reveal', word })
  })

  it('picks the first word when the drawer does not choose in time', () => {
    const t = start()
    const first = t.state.options[0]!
    t.advance(CHOOSE_MS)
    expect(t.state.phase).toBe('drawing')
    expect(t.state.word).toBe(first)
    expect(t.hostView()).toMatchObject({ phase: 'drawing', endsAt: t.now + DRAW_MS })
  })

  it('accepts strokes from the drawer only and keeps them in the canvas stream', () => {
    const t = start()
    const [guesser] = guessersOf(t)
    t.act(drawerOf(t), 'stroke', { id: 1, color: 0, width: 1, points: [1, 1] })
    expect(t.stream('canvas'), 'no drawing before a word is chosen').toEqual([])
    toDrawing(t)

    t.act(guesser!, 'stroke', { id: 9, color: 0, width: 1, points: [5, 5, 6, 6] })
    expect(t.stream('canvas')).toEqual([])

    const out = t.act(drawerOf(t), 'stroke', { id: 1, color: 2, width: 0, points: [10, 20, 30, 40] })
    expect(out).toEqual([{ kind: 'stream', to: 'host', name: 'canvas', reset: false, items: [{ s: 1, c: 2, w: 0, p: [10, 20, 30, 40] }] }])
    t.act(drawerOf(t), 'stroke', { id: 1, color: 2, width: 0, points: [30, 40, 50, 60] })
    expect(t.stream('canvas')).toHaveLength(2)

    // A TV that reloads gets the picture back, starting from a clean pad.
    expect(t.session.attach(t.now, { role: 'host' })[1]).toEqual({
      kind: 'stream',
      name: 'canvas',
      reset: true,
      items: [
        { s: 1, c: 2, w: 0, p: [10, 20, 30, 40] },
        { s: 1, c: 2, w: 0, p: [30, 40, 50, 60] },
      ],
    })
    // Phones are not in the stream's audience.
    expect(t.session.attach(t.now, { role: 'player', id: t.state.drawerId })).toHaveLength(1)

    t.act(guesser!, 'clear')
    expect(t.stream('canvas')).toHaveLength(2)
    t.act(drawerOf(t), 'clear')
    expect(t.stream('canvas')).toEqual([])
  })

  it('rejects malformed strokes before they reach the game', () => {
    const t = start()
    toDrawing(t)
    const drawer = drawerOf(t)
    const bad: unknown[] = [
      { id: 1, color: 0, width: 0, points: [] },
      { id: 1, color: 0, width: 0, points: [1, 2, 3] },
      { id: 1, color: 0, width: 0, points: [1001, 5] },
      { id: 1, color: 0, width: 0, points: [5, 751] },
      { id: 1, color: 0, width: 0, points: [1.5, 2] },
      { id: 1, color: 99, width: 0, points: [1, 2] },
      { id: 1, color: 0, width: 3, points: [1, 2] },
      { id: 1, color: 0, width: 0, points: Array.from({ length: 130 }, () => 1) },
      { id: 1, color: 0, width: 0, points: 'x' },
    ]
    for (const payload of bad) t.actRaw(drawer, 'stroke', payload)
    expect(t.rejects).toHaveLength(bad.length)
    expect(t.stream('canvas')).toEqual([])
    expect(t.faults).toEqual([])
  })

  it('stops accepting strokes when the picture is full', () => {
    const t = start()
    toDrawing(t)
    const drawer = drawerOf(t)
    for (let i = 0; i < MAX_SEGMENTS + 5; i++) t.act(drawer, 'stroke', { id: 1, color: 0, width: 0, points: [1, 1, 2, 2] })
    expect(t.stream('canvas')).toHaveLength(MAX_SEGMENTS)
    expect(t.faults).toEqual([])
  })

  it('scores guesses by speed, shows wrong guesses on the TV, and pays the drawer', () => {
    const t = start()
    const word = toDrawing(t)
    const drawer = drawerOf(t)
    const [first, second] = guessersOf(t) as [string, string]

    t.act(first, 'guess', { text: 'definitely not it' })
    expect(t.playerView(first)).toMatchObject({ guessed: false, lastGuess: 'definitely not it' })
    expect(t.hostView()).toMatchObject({ feed: [{ name: first, text: 'definitely not it' }], guessed: [] })

    t.act(drawer, 'guess', { text: word })
    expect(t.state.guessed).toEqual({})

    t.act(first, 'guess', { text: `  ${word.toUpperCase()}! ` })
    expect(t.playerView(first)).toMatchObject({ guessed: true })
    expect(t.hostView()).toMatchObject({ guessed: [first] })
    expect(t.events).toEqual([{ name: 'correct', data: { name: first }, to: 'host' }])
    // The right word never appears in the public feed.
    expect(JSON.stringify(t.hostView())).not.toContain(word.toUpperCase())

    t.advance(DRAW_MS / 2)
    t.act(second, 'guess', { text: word })
    const host = t.hostView()
    if (host.phase !== 'reveal') throw new Error('turn should end once everyone has guessed')
    const gained = Object.fromEntries(host.scores.map((s) => [s.name, s.gained]))
    expect(gained).toEqual({ [first]: 1000, [second]: 650, [drawer]: 300 })
    expect(t.session.nextWakeAt()).toBe(t.now + REVEAL_MS)
  })

  it('gives every player one turn, then shows the final ranking and ends', () => {
    const t = start()
    const drawers: string[] = []
    for (let turn = 0; turn < 3; turn++) {
      drawers.push(drawerOf(t))
      const word = toDrawing(t, turn % 3)
      t.act(guessersOf(t)[0]!, 'guess', { text: word })
      t.advance(DRAW_MS)
      expect(t.hostView().phase).toBe('reveal')
      t.advance(REVEAL_MS)
    }
    expect(new Set(drawers).size).toBe(3)
    expect(t.stream('canvas')).toEqual([])
    const final = t.hostView()
    if (final.phase !== 'final') throw new Error('expected final')
    expect(final.scores.map((s) => s.score)).toEqual(final.scores.map((s) => s.score).sort((a, b) => b - a))
    expect(t.playerView(final.scores[0]!.name)).toMatchObject({ phase: 'final', rank: 1, of: 3 })
    t.advance(FINAL_MS)
    expect(t.ended).toBe(true)
    expect(t.faults).toEqual([])
  })

  it('wipes the picture between turns and never repeats offered words', () => {
    const t = start(['Ann', 'Bob'])
    const offered: number[] = [...t.state.options]
    toDrawing(t)
    t.act(drawerOf(t), 'stroke', { id: 1, color: 0, width: 0, points: [1, 1] })
    t.advance(DRAW_MS + REVEAL_MS)
    expect(t.state.phase).toBe('choosing')
    expect(t.stream('canvas')).toEqual([])
    offered.push(...t.state.options)
    expect(new Set(offered).size).toBe(6)
  })

  it('moves on when the drawer leaves, and lets a late joiner draw last', () => {
    const t = start()
    const dee = t.join('Dee')
    expect(t.state.order[t.state.order.length - 1]).toBe(dee.id)
    expect(t.playerView('Dee')).toMatchObject({ phase: 'choosing', role: 'guess' })

    const first = drawerOf(t)
    t.leave(first)
    expect(t.state.phase).toBe('choosing')
    expect(drawerOf(t)).not.toBe(first)
    expect(t.hostView()).toMatchObject({ turn: 2, turns: 4 })

    toDrawing(t)
    const second = drawerOf(t)
    t.leave(second)
    expect(t.hostView().phase).toBe('reveal')
    expect(t.faults).toEqual([])
  })
})

describe('helpers', () => {
  it('normalizeGuess ignores case, accents, spaces and punctuation', () => {
    expect(normalizeGuess('  Ice-Cream! ')).toBe('icecream')
    expect(normalizeGuess('Éléphant')).toBe('elephant')
    expect(normalizeGuess('hot dog')).toBe(normalizeGuess('HotDog'))
    expect(normalizeGuess('cat')).not.toBe(normalizeGuess('cats'))
  })

  it('hintFor blanks letters and keeps word gaps', () => {
    expect(hintFor('cat')).toBe('_ _ _')
    expect(hintFor('hot dog')).toBe('_ _ _   _ _ _')
  })

  it('every word is drawable text: lowercase letters and single spaces', () => {
    expect(new Set(WORDS).size).toBe(WORDS.length)
    for (const word of WORDS) expect(word, word).toMatch(/^[a-z]+( [a-z]+)*$/)
  })
})
