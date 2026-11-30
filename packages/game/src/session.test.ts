import { describe, expect, it } from 'vitest'
import { defineGame, GameSession, invalid, v } from './index.ts'
import type { Output } from './index.ts'
import { createTestSession } from './testing.ts'

interface CounterContract {
  hostView: { total: number; phase: string; names: string[]; online: number }
  playerView: { mine: number; secret: string }
  actions: {
    add: { amount: number }
    boom: undefined
    spam: { count: number }
    wipe: undefined
    finish: undefined
    arm: { name: string }
  }
  events: { cheer: { by: string }; whisper: { text: string } }
  streams: { log: number; forPlayers: string }
}

interface CounterState {
  total: number
  phase: 'open' | 'closed'
  byPlayer: Record<string, number>
  order: string[]
}

const counter = defineGame<CounterContract, CounterState>({
  id: 'counter',
  name: 'Counter',
  players: { min: 1, max: 4 },
  lateJoin: true,
  setup: () => ({ total: 0, phase: 'open', byPlayer: {}, order: [] }),
  start(state, ctx) {
    ctx.setTimer('close', 10_000)
    ctx.append('forPlayers', 'welcome')
  },
  actions: {
    add: {
      input: v.object({ amount: v.int(1, 10) }),
      run(state, ctx, p) {
        if (state.phase !== 'open') return
        state.total += p.amount
        state.byPlayer[ctx.player.id] = (state.byPlayer[ctx.player.id] ?? 0) + p.amount
        ctx.emit('cheer', { by: ctx.player.name })
        ctx.emit('whisper', { text: 'psst' }, { player: ctx.player.id })
      },
    },
    boom: {
      input: v.none(),
      run(state, ctx) {
        state.total = 999
        ctx.emit('cheer', { by: 'nobody' })
        ctx.append('log', 1)
        ctx.setTimer('close', 1)
        throw new Error('boom')
      },
    },
    spam: {
      input: v.object({ count: v.int(0, 100) }),
      run(_state, ctx, p) {
        for (let i = 0; i < p.count; i++) ctx.append('log', i)
      },
    },
    wipe: {
      input: v.none(),
      run(_state, ctx) {
        ctx.resetStream('log')
      },
    },
    finish: {
      input: v.none(),
      run(_state, ctx) {
        ctx.end()
      },
    },
    arm: {
      input: v.object({ name: v.string(20) }),
      run(_state, ctx, p) {
        ctx.setTimer(p.name, 0)
      },
    },
  },
  timers: {
    close(state, ctx) {
      state.phase = 'closed'
      state.order.push('close')
      ctx.setTimer('after', 0)
    },
    after(state) {
      state.order.push('after')
    },
    first(state) {
      state.order.push('first')
    },
    second(state) {
      state.order.push('second')
    },
    loop(_state, ctx) {
      ctx.setTimer('loop', 0)
    },
  },
  streams: { log: { to: 'host', max: 5 }, forPlayers: { to: 'players' } },
  onPlayerJoin(state, _ctx, player) {
    state.byPlayer[player.id] = 0
  },
  onPlayerLeave(state, _ctx, player) {
    delete state.byPlayer[player.id]
  },
  views: {
    host: (state, ctx) => ({
      total: state.total,
      phase: state.phase,
      names: ctx.players.map((p) => p.name),
      online: ctx.players.filter((p) => p.connected).length,
    }),
    player: (state, _ctx, player) => ({ mine: state.byPlayer[player.id] ?? 0, secret: `for-${player.id}` }),
  },
})

const kinds = (outputs: Output[]): string[] => outputs.map((o) => o.kind)
const views = (outputs: Output[]): string[] =>
  outputs.flatMap((o) => (o.kind === 'view' ? [o.to.role === 'host' ? 'host' : o.to.id] : []))

describe('GameSession', () => {
  it('sends every client a first view on start', () => {
    const t = createTestSession(counter, { players: ['Ann', 'Bob'], autoStart: false })
    const out = t.start()
    expect(views(out).sort()).toEqual(['host', 'p1', 'p2'])
    expect(t.hostView()).toEqual({ total: 0, phase: 'open', names: ['Ann', 'Bob'], online: 2 })
    expect(t.start()).toEqual([])
  })

  it('resends only the views that changed', () => {
    const t = createTestSession(counter, { players: ['Ann', 'Bob'] })
    const out = t.act('Ann', 'add', { amount: 3 })
    expect(views(out).sort()).toEqual(['host', 'p1'])
    expect(t.playerView('Ann')).toEqual({ mine: 3, secret: 'for-p1' })
    expect(t.playerView('Bob')).toEqual({ mine: 0, secret: 'for-p2' })
  })

  it('routes events to the requested recipients', () => {
    const t = createTestSession(counter, { players: ['Ann', 'Bob'] })
    t.act('Bob', 'add', { amount: 1 })
    expect(t.events).toEqual([
      { name: 'cheer', data: { by: 'Bob' }, to: 'all' },
      { name: 'whisper', data: { text: 'psst' }, to: { players: ['p2'] } },
    ])
  })

  it('rejects invalid payloads, unknown actions and unknown players without touching state', () => {
    const t = createTestSession(counter, { players: ['Ann'] })
    t.actRaw('Ann', 'add', { amount: 11 })
    t.actRaw('Ann', 'add', { amount: '3' })
    t.actRaw('Ann', 'add', null)
    t.actRaw('Ann', 'add', [1])
    t.actRaw('Ann', 'nope', {})
    t.actRaw('ghost', 'add', { amount: 1 })
    expect(t.rejects.map((r) => r.reason)).toEqual([
      'invalid-payload',
      'invalid-payload',
      'invalid-payload',
      'invalid-payload',
      'unknown-action',
      'not-playing',
    ])
    expect(t.state.total).toBe(0)
    expect(t.faults).toEqual([])
  })

  it('does not resolve action or timer names through the prototype chain', () => {
    const t = createTestSession(counter, { players: ['Ann'] })
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(kinds(t.actRaw('Ann', name, {}))).toEqual(['reject'])
    }
    // Setting a timer named after an Object.prototype member must fail like any unknown timer.
    const out = t.actRaw('Ann', 'arm', { name: 'constructor' })
    expect(kinds(out)).toEqual(['fault'])
    expect(t.session.nextWakeAt()).toBe(t.now + 10_000)
  })

  it('rolls back state, timers, events and stream appends when a handler throws', () => {
    const t = createTestSession(counter, { players: ['Ann'] })
    t.act('Ann', 'add', { amount: 2 })
    const before = t.session.snapshot()
    const out = t.act('Ann', 'boom')
    expect(kinds(out)).toEqual(['fault'])
    expect(t.session.snapshot()).toEqual(before)
    expect(t.state.total).toBe(2)
    expect(t.stream('log')).toEqual([])
  })

  it('fires timers in due order, ties in scheduling order, and chains zero-delay timers', () => {
    const t = createTestSession(counter, { players: ['Ann'] })
    t.act('Ann', 'arm', { name: 'second' })
    t.act('Ann', 'arm', { name: 'first' })
    t.advance(0)
    expect(t.state.order).toEqual(['second', 'first'])
    t.advance(9_999)
    expect(t.state.phase).toBe('open')
    t.advance(1)
    expect(t.state.phase).toBe('closed')
    expect(t.state.order).toEqual(['second', 'first', 'close', 'after'])
    expect(t.session.nextWakeAt()).toBeNull()
  })

  it('stops a timer that reschedules itself forever', () => {
    const t = createTestSession(counter, { players: ['Ann'] })
    t.act('Ann', 'arm', { name: 'loop' })
    const out = t.session.advance(t.now)
    expect(out.filter((o) => o.kind === 'fault')).toHaveLength(1)
    expect(t.session.nextWakeAt()).toBe(t.now + 10_000)
  })

  it('keeps streams within max, resets them, and replays them on attach', () => {
    const t = createTestSession(counter, { players: ['Ann'] })
    const out = t.act('Ann', 'spam', { count: 3 })
    expect(out.filter((o) => o.kind === 'stream')).toHaveLength(3)
    expect(t.stream('log')).toEqual([0, 1, 2])
    t.act('Ann', 'spam', { count: 4 }) // only two more fit under max 5
    expect(t.stream('log')).toEqual([0, 1, 2, 0, 1])

    const hostAttach = t.session.attach(t.now, { role: 'host' })
    expect(hostAttach.map((o) => o.kind)).toEqual(['view', 'stream'])
    expect(hostAttach[1]).toEqual({ kind: 'stream', name: 'log', reset: true, items: [0, 1, 2, 0, 1] })

    const playerAttach = t.session.attach(t.now, { role: 'player', id: 'p1' })
    expect(playerAttach).toEqual([
      { kind: 'view', json: JSON.stringify({ mine: 0, secret: 'for-p1' }) },
      { kind: 'stream', name: 'forPlayers', reset: true, items: ['welcome'] },
    ])
    expect(t.session.attach(t.now, { role: 'player', id: 'ghost' })).toEqual([])

    const wiped = t.act('Ann', 'wipe')
    expect(wiped).toContainEqual({ kind: 'stream', to: 'host', name: 'log', reset: true, items: [] })
    expect(t.stream('log')).toEqual([])
  })

  it('handles late joins, leaves and connection changes', () => {
    const t = createTestSession(counter, { players: ['Ann'] })
    const cara = t.join('Cara')
    expect(t.hostView().names).toEqual(['Ann', 'Cara'])
    expect(t.state.byPlayer[cara.id]).toBe(0)

    const offline = t.setConnected('Cara', false)
    expect(views(offline)).toEqual(['host'])
    expect(t.hostView().online).toBe(1)
    expect(t.setConnected('Cara', false)).toEqual([])

    t.leave('Cara')
    expect(t.hostView().names).toEqual(['Ann'])
    expect(cara.id in t.state.byPlayer).toBe(false)
    expect(kinds(t.actRaw(cara.id, 'add', { amount: 1 }))).toEqual(['reject'])
  })

  it('ends on ctx.end() and ignores everything after', () => {
    const t = createTestSession(counter, { players: ['Ann'] })
    expect(kinds(t.act('Ann', 'finish'))).toEqual(['end'])
    expect(t.ended).toBe(true)
    expect(t.session.nextWakeAt()).toBeNull()
    expect(t.act('Ann', 'add', { amount: 1 })).toEqual([])
    expect(t.advance(60_000)).toEqual([])
    expect(t.session.attach(t.now, { role: 'host' })).toEqual([])
  })

  it('is deterministic for a seed and survives snapshot and restore', () => {
    const dice = defineGame<{ hostView: number[]; playerView: null; actions: { roll: undefined }; events: object; streams: object }, { rolls: number[] }>({
      id: 'dice',
      name: 'Dice',
      players: { min: 1, max: 2 },
      setup: (ctx) => ({ rolls: [ctx.randomInt(6)] }),
      actions: { roll: { input: v.none(), run: (state, ctx) => void state.rolls.push(ctx.randomInt(6)) } },
      views: { host: (state) => state.rolls, player: () => null },
    })
    const play = (seed: number): number[] => {
      const t = createTestSession(dice, { players: ['Ann'], seed })
      for (let i = 0; i < 20; i++) t.act('Ann', 'roll')
      return t.hostView()
    }
    expect(play(7)).toEqual(play(7))
    expect(play(7)).not.toEqual(play(8))
    expect(play(7).every((n) => Number.isInteger(n) && n >= 0 && n < 6)).toBe(true)

    const a = createTestSession(dice, { players: ['Ann'], seed: 7 })
    for (let i = 0; i < 5; i++) a.act('Ann', 'roll')
    const copy = GameSession.restore(dice, JSON.parse(JSON.stringify(a.session.snapshot())))
    for (let i = 0; i < 15; i++) {
      a.act('Ann', 'roll')
      copy.act(a.now, 'p1', 'roll', undefined)
    }
    expect(copy.peekState()).toEqual(a.state)
    expect(copy.peekState().rolls).toEqual(play(7))
  })
})

describe('defineGame', () => {
  const base = {
    name: 'X',
    players: { min: 1, max: 2 },
    setup: () => ({}),
    actions: {},
    views: { host: () => null, player: () => null },
  }
  type Empty = { hostView: null; playerView: null; actions: object; events: object; streams: object }

  it('rejects malformed definitions at startup', () => {
    expect(() => defineGame<Empty, object>({ ...base, id: 'Bad Id' })).toThrow(/id must be/)
    expect(() => defineGame<Empty, object>({ ...base, id: 'ok', players: { min: 3, max: 2 } })).toThrow(/players/)
    expect(() => defineGame<Empty, object>({ ...base, id: 'ok', actions: { go: { run() {} } } as never })).toThrow(/action "go"/)
    expect(defineGame<Empty, object>({ ...base, id: 'ok-1' }).id).toBe('ok-1')
  })
})

describe('validators', () => {
  it('accept and reject as documented', () => {
    expect(v.int(0, 3)(2)).toBe(2)
    expect(v.int(0, 3)(2.5)).toBe(invalid)
    expect(v.int(0, 3)(4)).toBe(invalid)
    expect(v.number(0, 1)(Number.NaN)).toBe(invalid)
    expect(v.string(5)('  hi ')).toBe('hi')
    expect(v.string(5)('toolong')).toBe(invalid)
    expect(v.string(5, { minLength: 1 })('   ')).toBe(invalid)
    expect(v.oneOf(['a', 'b'])('b')).toBe('b')
    expect(v.oneOf(['a', 'b'])('c')).toBe(invalid)
    expect(v.none()(undefined)).toBeUndefined()
    expect(v.none()(0)).toBe(invalid)
    expect(v.intArray(4, 0, 9)([1, 2, 3])).toEqual([1, 2, 3])
    expect(v.intArray(2, 0, 9)([1, 2, 3])).toBe(invalid)
    expect(v.intArray(4, 0, 9)([1, '2'])).toBe(invalid)
    expect(v.array(v.boolean(), 2)([true, false])).toEqual([true, false])
    expect(v.optional(v.int(0, 1))(undefined)).toBeUndefined()
  })

  it('object() copies declared fields only and ignores inherited ones', () => {
    const shape = v.object({ a: v.int(0, 9), b: v.optional(v.string(3)) })
    expect(shape({ a: 1, b: 'x', extra: 'dropped' })).toEqual({ a: 1, b: 'x' })
    expect(shape({ b: 'x' })).toBe(invalid)
    expect(shape(Object.create({ a: 1 }))).toBe(invalid)
    expect(shape(JSON.parse('{"a":1,"__proto__":{"polluted":true}}'))).toEqual({ a: 1, b: undefined })
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(shape([1])).toBe(invalid)
    expect(shape(new Date())).toBe(invalid)
  })
})
