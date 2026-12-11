# Tutorial: build a game

This tutorial builds a complete game, **Reaction**, from an empty folder to a round played on the TV.
It takes about half an hour and uses every part of the SDK that a typical game needs.

The game: the TV shows a red panel. After a random few seconds it turns green, and the fastest phone to
tap wins the round. Tap before green and you sit that round out. Five rounds, most points wins.

The finished code is in [`examples/reaction`](../examples/reaction). Every code block below that names a
file is compared with that file by `npm run lint`, so what you read here is the code that runs and is
tested. To type along, use another name wherever this page says `reaction`.

## Before you start

- Node 22.18 or newer, this repository cloned, `npm install` done.
- Read "How it works" in the [README](../README.md). It is five lines.
- Start the demo with `npm run dev` and leave it running. It rebuilds the TV and phone pages and restarts
  the server whenever you save a file. Open `http://localhost:8787/` to see the lobby.

## 1. How a game is put together

A game is one package. Four of its files matter:

| File | Runs | Job |
| --- | --- | --- |
| `contract.ts` | nowhere, it is only types | What the logic and the views agree on: the shape of each view, the actions, the events. |
| `logic.ts` | on the server | The rules. Owns all state, handles actions and timers, computes a view per client. |
| `host.tsx` | in the TV page | Draws the TV's view. |
| `controller.tsx` | in the phone page | Draws one player's view and sends actions. |

Everything moves in one loop:

```
phone sends action ──> logic changes state ──> logic computes views ──> TV and phones draw them
```

Three rules follow from that loop, and the rest of this page applies them:

1. **All state lives in the logic.** A view never keeps game state of its own. It draws what it is given.
2. **Each client gets its own view.** The TV's view and every phone's view are computed separately, so
   each one contains only what that screen may know.
3. **Phones are not trusted.** Whatever a phone sends is checked before the logic sees it.

## 2. Create the package

Make a folder `examples/reaction` with a `src` folder inside, and add two files.

<!-- from: examples/reaction/package.json -->
```json
{
  "name": "@tvgame/example-reaction",
  "version": "0.1.0",
  "description": "Reaction demo game for tvgame: the worked example of docs/tutorial.md.",
  "type": "module",
  "license": "MIT",
  "sideEffects": [
    "*.css"
  ],
  "files": [
    "dist",
    "!dist/**/*.test.*",
    "src/*.css"
  ],
  "private": true,
  "exports": {
    "./contract": {
      "@tvgame/source": "./src/contract.ts",
      "types": "./dist/contract.d.ts",
      "default": "./dist/contract.js"
    },
    "./logic": {
      "@tvgame/source": "./src/logic.ts",
      "types": "./dist/logic.d.ts",
      "default": "./dist/logic.js"
    },
    "./host": {
      "@tvgame/source": "./src/host.tsx",
      "types": "./dist/host.d.ts",
      "default": "./dist/host.js"
    },
    "./controller": {
      "@tvgame/source": "./src/controller.tsx",
      "types": "./dist/controller.d.ts",
      "default": "./dist/controller.js"
    },
    "./host.css": "./src/host.css",
    "./controller.css": "./src/controller.css"
  },
  "dependencies": {
    "@tvgame/client": "^0.1.0",
    "@tvgame/game": "^0.1.0",
    "@tvgame/ui": "^0.1.0",
    "preact": "^10.29.8"
  }
}
```

The `exports` are the point of this file. The server imports only `./logic`; the TV page imports only
`./host`; the phone page imports only `./controller`. Separate entry points are what keep game rules and
secrets out of the code that is sent to browsers. The `@tvgame/source` lines let the tools use your
TypeScript directly, so you never build the package by hand while developing.

<!-- from: examples/reaction/tsconfig.json -->
```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "jsx": "react-jsx",
    "jsxImportSource": "preact"
  },
  "include": ["src"],
  "references": [{ "path": "../../packages/game" }, { "path": "../../packages/client" }, { "path": "../../packages/ui" }]
}
```

Then tell the repository about the package. Add it to the `references` list in the root `tsconfig.json`,
so `npm run typecheck` covers it:

<!-- from: tsconfig.json -->
```json
    {
      "path": "examples/reaction"
    },
```

Run `npm install` once more. It links the new package into the workspace.

## 3. The contract

Start with the types, because they pin down what the game is before any code exists. Create
`src/contract.ts`:

<!-- from: examples/reaction/src/contract.ts -->
```ts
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
```

What to notice:

- **`hostView` is a union keyed by `phase`.** TypeScript then makes the TV code handle every phase, and
  will not let it read `results` while the phase is `wait`.
- **The phone's view has no `wait` and `go`.** Rule 2 at work: a phone must not learn when the light
  turns green by any route but the TV, so its view simply does not contain that fact.
- **The action carries `round`.** A tap can be in flight when a round ends. With the round number in the
  payload, the logic can tell a late tap from a real one.
- **`falseStart` is an event, not part of a view.** Section 4.3 explains the difference.
- This file imports nothing. A contract is plain types and needs no SDK.

## 4. The logic

Create `src/logic.ts`. This section goes through it piece by piece.

### 4.1 State and constants

<!-- from: examples/reaction/src/logic.ts -->
```ts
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
```

State must be **plain JSON**: objects, arrays, strings, numbers, booleans, null. No classes, `Map`, `Set`
or `Date`. That is what lets the runtime copy it, compare it and roll it back.

### 4.2 Define the game

<!-- from: examples/reaction/src/logic.ts -->
```ts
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
```

- `id` goes over the wire and into file names; `name` is what the lobby shows.
- `players` is checked when the first player presses Start.
- `setup` returns the first state. `start` runs once right after it and may set timers.

### 4.3 Start a round

<!-- from: examples/reaction/src/logic.ts -->
```ts
function beginRound(state: ReactionState, ctx: Ctx): void {
  state.round++
  state.phase = 'wait'
  state.goAt = 0
  state.tooEarly = []
  state.taps = {}
  ctx.setTimer('green', WAIT_MIN_MS + ctx.randomInt(WAIT_MAX_MS - WAIT_MIN_MS))
}
```

Handlers change `state` in place. Everything else goes through `ctx`:

| Need | Use | Never use |
| --- | --- | --- |
| The time | `ctx.now` | `Date.now()` |
| Randomness | `ctx.random()`, `ctx.randomInt(n)`, `ctx.shuffle(list)` | `Math.random()` |
| Something later | `ctx.setTimer(name, ms)` | `setTimeout` |

The reason is the same for all three: the runtime supplies time and randomness, so a whole game can be
replayed in a test with a fake clock and a fixed seed (section 5).

### 4.4 Handle the tap

<!-- from: examples/reaction/src/logic.ts -->
```ts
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
```

- **`input` is rule 3.** The payload comes from a phone, so it could be anything. `v.object`, `v.int` and
  the other validators in `v` describe what is acceptable; anything else is dropped before `run` is
  called, and `run` receives exactly what the validator returned. Every action must declare one.
- **`ctx.player` is who sent it.** The server knows this from the connection. Never put a player id in a
  payload and believe it.
- **An action is a request, not a command.** `run` decides whether it counts. Here it ignores a tap for
  another round, a second tap, and a tap after the round is over.
- **The reaction time is measured on the server**, from the moment the light turned green to the moment
  the tap arrived. A phone could lie about its own clock.

`ctx.emit` sends an **event**: a one-off message, here to the TV, which flashes. Events are for cues like
a flash or a sound. They are not stored, and a screen that is reconnecting at that moment never gets
one. So the fact that matters, who is out, is written into `state` on the line above, where the views
pick it up. If losing a message would break the game, it belongs in state.

### 4.5 End the round

<!-- from: examples/reaction/src/logic.ts -->
```ts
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
```

- `ctx.players` lists everyone in the game, including players whose phone is offline at the moment:
  those have `connected: false`. A phone that locked its screen should not hold up the whole room, so
  the round only waits for connected players.
- `state.nextAt` is a **deadline**, a point in server time. The TV turns it into a countdown (section 6).
  Send deadlines, never "seconds left": a number that changes every second would mean a new view every
  second.

### 4.6 Timers

<!-- from: examples/reaction/src/logic.ts -->
```ts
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
```

A timer is a named handler. `ctx.setTimer('green', ms)` schedules the handler called `green`; setting a
name again replaces the earlier schedule, and `ctx.clearTimer` cancels it. `ctx.end()` finishes the game
and returns the room to the lobby.

### 4.7 Views

Two small helpers build the lists the TV shows:

<!-- from: examples/reaction/src/logic.ts -->
```ts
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
```

And the views themselves:

<!-- from: examples/reaction/src/logic.ts -->
```ts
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
```

`views.host` builds what the TV gets. `views.player` runs once per player and builds what that phone
gets. They are plain functions from state to data, and they must not change state.

You never call them and never send anything. After every action and every timer the runtime calls them
for all clients, compares each result with what that client already has, and sends only the ones that
changed. Two consequences worth knowing:

- **Leaving something out of a view is how you keep it secret.** `goAt` appears in neither view, so no
  client can know it. When the light turns green, the phones' views do not change at all, so the server
  sends the phones nothing.
- **Views are sent whole.** Keep them small: what the screen needs now, not the entire state.

### 4.8 Players coming and going

<!-- from: examples/reaction/src/logic.ts -->
```ts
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
```

- With `lateJoin: true`, someone who joins the room mid-game is added to the running game and
  `onPlayerJoin` is called. Without it they wait in the lobby until the next game.
- `onPlayerLeave` is called when a player is removed from the room. A dropped connection is not a leave:
  the player stays in `ctx.players` with `connected: false` and gets their view back when they return.

That is the whole game: about 175 lines.

## 5. Test the logic

Because the logic touches the outside world only through `ctx`, it runs in a test with no server, no
browser and no waiting. Create `src/logic.test.ts`:

<!-- from: examples/reaction/src/logic.test.ts -->
```ts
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
```

<!-- from: examples/reaction/src/logic.test.ts -->
```ts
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
```

Run it with `npx vitest run examples/reaction`. The test session gives you:

| | |
| --- | --- |
| `t.act(player, action, payload)` | Send an action as a player, by name. Validated like a real one. |
| `t.actRaw(player, action, anything)` | Send a malformed payload, to test that it is rejected. |
| `t.advance(ms)` | Move the fake clock; timers fire at their exact times. |
| `t.hostView()`, `t.playerView(player)` | What that client would see now. |
| `t.state` | The state, to look at. |
| `t.events`, `t.faults`, `t.rejects` | Events sent, handlers that threw, actions that were refused. |
| `t.join(name)`, `t.leave(player)`, `t.setConnected(player, false)` | Players coming and going. |
| `t.ended` | Whether the game called `ctx.end()`. |

Tests worth writing for any game: a full game from start to `t.ended`, each way an action can be refused,
and one that checks a secret is missing from the views of clients that must not have it. The rest of
`logic.test.ts` in the repository shows all three.

## 6. The TV view

The views use Preact through the SDK's optional `ui` package. Create `src/host.tsx`:

<!-- from: examples/reaction/src/host.tsx -->
```tsx
function ReactionHost({ game, view }: GameProps<ReactionContract, 'host'>): JSX.Element {
  const seconds = useCountdown(game, view.phase === 'result' ? view.nextAt : null)

  // Flash when someone jumps the gun. The event is only a cue: who is out is in the view,
  // so a TV that misses the event (it was reconnecting, say) still shows the right thing.
  const [flash, setFlash] = useState(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = game.onEvent('falseStart', () => {
      setFlash(true)
      clearTimeout(timer)
      timer = setTimeout(() => setFlash(false), 400)
    })
    return () => {
      off()
      clearTimeout(timer)
    }
  }, [game])
```

The component gets two things. `view` is the latest host view, already typed as `ReactionHostView`; the
component is rendered again whenever a new one arrives. `game` is the handle for everything else:

- `useCountdown(game, deadline)` turns a server-time deadline into whole seconds left and keeps it
  ticking. It corrects for the TV's own clock, which is often wrong by seconds.
- `game.onEvent(name, listener)` subscribes to an event and returns a function that unsubscribes.

The rest of the component returns markup per phase. This is the main one; copy the imports at the top of
the file and the two list screens (result and final scores) from
[`host.tsx`](../examples/reaction/src/host.tsx) in the repository.

<!-- from: examples/reaction/src/host.tsx -->
```tsx
  return (
    <div class="rx">
      <div class="rx-head">
        Round {view.round} of {view.rounds}
      </div>
      <div class={`rx-light rx-light-${view.phase}${flash ? ' rx-light-flash' : ''}`} data-testid="reaction-light">
        {view.phase === 'go' ? 'TAP!' : 'Wait for green'}
      </div>
      <div class="rx-foot">
        {view.tooEarly.length > 0 ? `Too early: ${view.tooEarly.join(', ')}` : `${view.tapped} of ${view.players} tapped`}
      </div>
    </div>
  )
}

export const host: HostGame<ReactionContract> = preactGame(ReactionHost)
```

The last line is what the package exports: `preactGame` wraps the component as a `HostGame`, the
framework-free shape the SDK mounts.

### Rules for the TV

The TV page must run on TV browsers from 2018, which are far behind phones. Three rules keep you safe,
and `npm run lint` enforces the first.

**1. TV stylesheets use an old, small part of CSS.** Flexbox without `gap`, no grid, no `aspect-ratio`, no
`clamp()`. Use margins for spacing. Put the TV styles in `src/host.css`:

<!-- from: examples/reaction/src/host.css -->
```css
.rx {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
}

.rx-head {
  flex: 0 0 auto;
  margin-bottom: 1.5rem;
  color: #aab3d1;
  font-size: 2rem;
}

.rx-light {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  justify-content: center;
  border-radius: 2rem;
  font-size: 10rem;
  font-weight: bold;
}

/* Colour is not the only signal: the words change too. */
.rx-light-wait {
  background: #8e1b1b;
}

.rx-light-go {
  background: #1e8e3e;
}

.rx-light-flash {
  box-shadow: inset 0 0 0 1.5rem #ffcc33;
}
```

The file goes on with the styles of the two list screens; copy those from
[`host.css`](../examples/reaction/src/host.css).

**2. Size everything in `rem`.** On the TV page `1rem` is 1/96 of the screen width: 20 pixels on a 1080p
TV. A layout drawn for 1920×1080 then fits every TV. Your game is given the title-safe area, the screen
minus a 5% margin, which is 86.4rem wide and 48.6rem high on a 16:9 screen.

**3. Never need the remote.** Players hold phones, not the TV remote. Anything a person must press
belongs on the phone.

Two more habits: do not signal with colour alone (the panel also changes its words), and avoid newer
browser APIs such as `ResizeObserver` in TV code. `npm run check:bundles` scans the built TV page for
those.

## 7. The phone view

Create `src/controller.tsx`:

<!-- from: examples/reaction/src/controller.tsx -->
```tsx
import type { ControllerGame } from '@tvgame/client'
import { preactGame } from '@tvgame/ui'
import type { GameProps } from '@tvgame/ui'
import type { JSX } from 'preact'
import type { ReactionContract, ReactionPlayerView } from './contract.ts'

function messageOf(view: ReactionPlayerView): string {
  if (view.phase === 'final') return 'Game over'
  if (view.status === 'tooEarly') return 'Too early. You sit this round out'
  if (view.status === 'tapped') return `${view.ms} ms`
  return view.phase === 'play' ? 'Tap when the TV turns green' : 'No tap'
}

function ReactionController({ game, view }: GameProps<ReactionContract, 'player'>): JSX.Element {
  const tap = (): void => void game.act('tap', { round: view.round })
  const canTap = view.phase === 'play' && view.status === 'ready'

  return (
    <div class="rxc">
      <p class="rxc-message" role="status">
        {messageOf(view)}
      </p>
      <button
        type="button"
        class="rxc-button"
        disabled={!canTap}
        // Act on touch-down. Waiting for the finger to lift, as a click does, would add to the reaction time.
        onPointerDown={tap}
        // A click with detail 0 came from the keyboard, so no pointer press went before it.
        onClick={(event) => {
          if (event.detail === 0) tap()
        }}
      >
        Tap
      </button>
      <p class="rxc-score">{view.score} points</p>
    </div>
  )
}

export const controller: ControllerGame<ReactionContract> = preactGame(ReactionController)
```

- **`game.act('tap', { round: view.round })` is typed by the contract.** A misspelt action or a wrong
  payload is a compile error.
- **The phone keeps no state of its own.** After a tap the button is disabled because the next view says
  `status: 'tapped'`, not because the phone remembered tapping. Rule 1: if the tap never reached the
  server, the button stays live, which is the truth.
- **It imports the contract, never the logic.** `npm run lint` fails if a view file imports `./logic`,
  because that would ship the rules, and any secrets in them, to every phone.

Phone styles go in `src/controller.css`; copy
[`controller.css`](../examples/reaction/src/controller.css) or write your own. Phones run current
browsers, so there are no CSS restrictions there. The game is given the whole screen below the name bar.

## 8. Add the game to the demo app

A game does nothing until an app registers its three parts. In the demo app that is five small edits.

The logic, in the server:

<!-- from: apps/demo/server/main.ts -->
```ts
import { reaction } from '@tvgame/example-reaction/logic'
```

<!-- from: apps/demo/server/main.ts -->
```ts
  games: [quiz, pictionary, snakes, reaction, flap],
```

The TV view and its styles, in the TV page:

<!-- from: apps/demo/host/main.tsx -->
```tsx
import { host as reaction } from '@tvgame/example-reaction/host'
```

<!-- from: apps/demo/host/main.tsx -->
```tsx
import '@tvgame/example-reaction/host.css'
```

<!-- from: apps/demo/host/main.tsx -->
```tsx
render(<HostShell title="tvgame demo" games={{ quiz, pictionary, snakes, reaction, flap }} debug={debug} />, document.getElementById('app')!)
```

The phone view and its styles, in the phone page:

<!-- from: apps/demo/controller/main.tsx -->
```tsx
import { controller as reaction } from '@tvgame/example-reaction/controller'
```

<!-- from: apps/demo/controller/main.tsx -->
```tsx
import '@tvgame/example-reaction/controller.css'
```

<!-- from: apps/demo/controller/main.tsx -->
```tsx
    games={{ quiz, pictionary, snakes, reaction, flap }}
```

The key in both `games` maps must equal the game's `id`.

Finally, declare the dependency in `apps/demo/package.json` and the reference in
`apps/demo/tsconfig.json`, then run `npm install`:

<!-- from: apps/demo/package.json -->
```json
    "@tvgame/example-reaction": "^0.1.0",
```

<!-- from: apps/demo/tsconfig.json -->
```json
    {
      "path": "../../examples/reaction"
    }
```

## 9. Run it

1. `npm run dev`, if it is not running already.
2. Open `http://localhost:8787/` in a browser window. That is the TV.
3. Open the join address shown there in a second window, and again in a third. Those are two phones.
   Narrow the windows to phone width.
4. In the first phone window, pick **Reaction** and press Start.

For a real TV, open the address the server prints for your network, such as `http://192.168.1.20:8787/`,
in the TV's browser, and scan the QR code with a phone on the same Wi-Fi.

Things to try: tap before green in one window; reload the TV window mid-round (it comes back to the same
round); close a phone window and watch the round stop waiting for it.

## 10. Check your work

| Command | What it tells you |
| --- | --- |
| `npx vitest run examples/reaction` | The rules work. |
| `npm run typecheck` | Logic and views agree with the contract. |
| `npm run lint` | TV styles stay in the safe subset; views do not import logic; the package declares what it imports. |
| `npm run e2e` | The whole thing works in real browsers. `e2e/games.spec.ts` has a test per game to copy from. |

## 11. Beyond this game

### View, event or stream?

| | Use for | Delivery |
| --- | --- | --- |
| View | Everything a screen must show | Whole snapshot, sent when it changes and again after every reconnect |
| Event (`ctx.emit`) | Cues: a sound, a flash, a buzz | Once, to whoever is connected. Can be lost |
| Stream (`ctx.append`) | Data that only grows | Kept by the SDK, replayed in full after a reconnect |

Streams are for data too large to resend on every change. Pictionary uses one for the strokes of a
drawing: declare it in the game (`streams: { canvas: { to: 'host' } }`), add to it with
`ctx.append('canvas', item)`, empty it with `ctx.resetStream('canvas')`, and read it in a view with
`game.onStream('canvas', (items, reset) => ...)`. See `examples/pictionary`.

`ctx.emit(event, data, to)` takes `'host'`, `'players'`, `'all'` (the default) or `{ player: id }`.

### When a handler throws

If an action or timer handler throws, the runtime puts the state back as it was before the handler ran,
discards the timers, events and stream items it had queued, logs the error, and carries on. One bad tap
cannot leave a game half-changed. In tests, `t.faults` lists what threw.

### Limits

A phone may send 30 actions a second, 60 in a burst, each up to 16 KiB. More than enough for buttons and
for drawing; a game that needs more is sending too much.

### Without Preact

`ui` is optional. A view is any object with one method:

```ts
export const host: HostGame<MyContract> = {
  mount(element, game) {
    const off = game.onView((view) => {
      element.textContent = JSON.stringify(view)
    })
    return off // called when the game leaves the screen
  },
}
```

`game` also has `view()`, `onEvent`, `onStream`, `act`, `players()`, `onPlayers`, `me()` and
`serverNow()`. `examples/pictionary` is written this way, with a canvas.

### How fast can a game be?

Every input travels phone, server, TV, and the server sends a fresh view after each step. That suits
games that move in steps of about 100 ms or slower. `examples/snakes` moves every snake seven times a
second from one repeating timer. A game that must show input within a frame or two needs a different
transport and is not covered.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| The game is not in the lobby | It is not in `createRoomServer({ games })`, or the server was not restarted. |
| "This screen cannot show the selected game" | The view is missing from the page's `games` map, or its key differs from the game's `id`. |
| Start is greyed out on the phone | Fewer or more players in the room than the game's `players.min` and `players.max`. The phone says which. |
| An action has no effect | Its payload failed the `input` validator. In a test, look at `t.rejects`; on the server, run with `DEBUG=1`. |
| The server logs "game handler failed" | A handler threw; state was rolled back. A common cause is `ctx.setTimer` with a name that has no entry in `timers`. |
| A view never updates | The view function returned the same data. Check that the handler changed `state` and that the view reads that part. |
| `npm run lint` rejects `host.css` | A CSS feature newer than the TV floor. The message names it. |
| It works in the laptop browser but not on the TV | Open the TV page with `?debug=1` and read the server's client log; TV browsers have no developer tools. |
