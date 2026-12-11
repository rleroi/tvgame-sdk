# tvgame

An SDK for party games that are shown on a TV and played from phones. The TV shows a QR code, phones scan
it and become controllers. No install on the phone.

Four demo games ship with it: a quiz, a pictionary, a multiplayer snake and a reaction game. They are
deliberately rough; the framework is the product.

New here and want to build a game? Follow the [tutorial](docs/tutorial.md): it builds the reaction game
step by step, from an empty folder to a round on the TV.

## How it works

```
Phone  (controller page) ──┐
Phone  (controller page) ──┼─ WebSocket ─ Room server (Node) ─ runs the game, owns state and timers
TV     (host page)       ──┘
```

- **Game logic runs on the server.** The TV and the phones are web pages that draw what the server sends.
  Nothing is rendered or encoded on the server, so one small VM serves thousands of players.
- **Each client gets its own view.** The server computes one view for the TV and one per phone, so a
  secret (the quiz answer, the pictionary word) only reaches the clients allowed to see it.
- **Any client can drop and come back.** Reload the TV page or lock a phone: it resumes with a stored token.
- **The TV remote is never needed.** The first player to join runs the room from their phone.

## Quick start

Needs Node 22.18 or newer.

```sh
npm install
npm run build      # compile packages, build the TV and phone pages
npm start          # demo server on port 8787; prints the address to open on the TV
```

Open the printed address on the TV (or any browser), scan the QR code with a phone, pick a game, start.
On one computer you can try it with two browser windows: `http://localhost:8787/` and the join address shown there.

For development, `npm run dev` rebuilds the pages and restarts the server on every change.

| Command | What it does |
| --- | --- |
| `npm test` | Unit and integration tests (game runtime, room server, client, both games). |
| `npm run e2e` | Browser tests: one page as the TV, several as phones, real server. First run: `npx playwright install chromium`. |
| `npm run typecheck` | TypeScript, all packages and both pages. |
| `npm run lint` | Linter, dependency rules between packages, TV-safe CSS check, tutorial code matches the real files. |
| `npm run check:bundles` | After a build: TV bundle syntax level, missing-API scan, no game secrets in any bundle. |
| `npm run probe` | Standalone TV probe page on port 8790 (see "TV compatibility"). |

## Packages

```
packages/
  protocol/   Wire message types and codecs. Zero dependencies. Spec: PROTOCOL.md.
  game/       defineGame, the GameSession runtime, validators, test helper. Pure: no IO, no DOM.
  server/     createRoomServer: rooms, tokens, lobby, limits. Subpath /node: WebSocket adapter, static files.
  client/     connect(): reconnecting room client. Framework-free. Defines how a game mounts in a page.
  ui/         Optional Preact kit: TV lobby with QR, phone join flow, hooks.
examples/
  quiz/        Preact views, built on the ui kit.
  pictionary/  Plain DOM and canvas views, no ui kit. Uses a stream for the drawing.
  snakes/      Server-ticked arena game: the server moves every snake about seven times a second.
  flap/        One-button flying game: the server steps 20 times a second and the TV draws the frames in between.
  reaction/    The small game built in docs/tutorial.md.
apps/
  demo/        Server + TV page + phone page for the examples. Dockerfile at the repository root.
  probe/       One hand-written ES5 page that reports what a TV browser can do.
  webos/       LG webOS package for the TV page.
```

Dependencies point one way:

```
protocol ← client ← ui
protocol ← server → game
examples → game (logic), client and ui (views)
apps     → everything
```

`npm run lint` enforces this, plus two more rules: a package imports only what its `package.json`
declares, and a game's view files never import its logic or its data files.

Each piece can be replaced. Write your own shell on `client` instead of using `ui`. Run the room server
on another transport by implementing the four-method `Connection` interface. Write a client in another
language from `PROTOCOL.md`.

## Writing a game

This section is the short version. The [tutorial](docs/tutorial.md) is the long one, with a complete game.

A game is one package with a contract and three entry points.

**1. Contract** (`contract.ts`): the types shared by logic and views. No SDK import needed.

```ts
export interface DiceContract {
  hostView: { rolls: { name: string; value: number }[] }
  playerView: { mine: number | null }
  actions: { roll: undefined }
  events: Record<never, never>
  streams: Record<never, never>
}
```

**2. Logic** (`logic.ts`): runs on the server.

```ts
import { defineGame, v } from '@tvgame/game'
import type { DiceContract } from './contract.ts'

export const dice = defineGame<DiceContract, { rolls: Record<string, number> }>({
  id: 'dice',
  name: 'Dice',
  players: { min: 1, max: 8 },
  setup: () => ({ rolls: {} }),
  actions: {
    roll: {
      input: v.none(), // every action declares how its payload is validated
      run(state, ctx) {
        state.rolls[ctx.player.id] = 1 + ctx.randomInt(6)
        if (Object.keys(state.rolls).length === ctx.players.length) ctx.setTimer('finish', 5_000)
      },
    },
  },
  timers: {
    finish: (_state, ctx) => ctx.end(),
  },
  views: {
    host: (state, ctx) => ({ rolls: ctx.players.filter((p) => p.id in state.rolls).map((p) => ({ name: p.name, value: state.rolls[p.id]! })) }),
    player: (state, _ctx, player) => ({ mine: state.rolls[player.id] ?? null }),
  },
})
```

Rules of the runtime:

- State is plain JSON. Handlers mutate it in place.
- After every action or timer the runtime recomputes all views and sends the ones that changed.
- Payloads come from phones and are untrusted. The game only sees what its `input` validator returned.
- If a handler throws, state, timers, events and stream appends are rolled back.
- `ctx.now` and `ctx.random()` are injected, so a game is deterministic for a seed.
- Send deadlines, not countdowns: put `endsAt` (server time) in a view and let the client count down.
- Guard against late taps: include what the player was looking at (the question index) in the action
  payload and ignore it if the game has moved on.

**3. Views** (`host.tsx`, `controller.tsx`): run in browsers. With the Preact kit:

```tsx
import type { ControllerGame } from '@tvgame/client'
import { preactGame } from '@tvgame/ui'
import type { DiceContract } from './contract.ts'

export const controller: ControllerGame<DiceContract> = preactGame(({ game, view }) =>
  view.mine === null ? <button onClick={() => game.act('roll')}>Roll</button> : <p>You rolled {view.mine}</p>,
)
```

Without it, a view is any object with `mount(element, game)` that returns a cleanup function;
`examples/pictionary` is written that way.

**4. Register it** in the app: add the logic to `createRoomServer({ games: [...] })` in
`apps/demo/server/main.ts`, and the views to the `games` maps in `apps/demo/host/main.tsx` and
`apps/demo/controller/main.tsx`.

**5. Test it** without a server:

```ts
import { createTestSession } from '@tvgame/game/testing'

const t = createTestSession(dice, { players: ['Ann', 'Bob'] })
t.act('Ann', 'roll')
expect(t.playerView('Ann').mine).toBeGreaterThan(0)
t.act('Bob', 'roll')
t.advance(5_000) // fake clock; fires the timer
expect(t.ended).toBe(true)
```

### Views, events, streams

| | Use for | Delivery |
| --- | --- | --- |
| View | Everything a screen must show | Full snapshot, resent on change and after every reconnect |
| Event (`ctx.emit`) | Cues: a sound, a flash | Once, to whoever is connected. May be lost |
| Stream (`ctx.append`) | Data that only grows: pictionary strokes | Kept by the SDK, replayed in full on reconnect |

## TV compatibility

The TV page is built for **Chromium 53 and newer**, which covers Samsung and LG sets from 2018 on
(Samsung 2018 runs Chromium 56, LG 2018 runs 53, per the vendors' own tables).

- The build is legacy-only (`@vitejs/plugin-legacy`), so every TV runs the same transpiled code.
- TV stylesheets (`host.css`) stay within what Chromium 53 has: flexbox without `gap`, no grid, no
  `aspect-ratio`, no `clamp()`. `npm run lint` rejects anything else. Sizes are in `rem`, where `1rem` is
  1/96 of the screen width, so a layout drawn for 1920×1080 scales to any TV.
- Language features are polyfilled by the build. Browser APIs are not: TV view code must avoid
  `ResizeObserver`, `IntersectionObserver`, `AbortController` and friends. `npm run check:bundles` scans for them.
- TV browsers have no developer tools. The TV page posts uncaught errors to the server, which appends them to
  `client.jsonl` in its log folder (`apps/demo/logs/` when started with `npm start`). `?debug=1` adds an
  on-screen panel.

### Measured on real TVs

| TV | Engine | Result |
| --- | --- | --- |
| LG OLED, built-in browser | Chromium 79, viewport 1280×713 | Pages run at 60 fps, WebSocket works. **The screensaver starts about 2 min 10 s after the last remote key press, whatever the page does.** Tried and failed: animation, Screen Wake Lock (absent), a small looping video, a full-page video behind the content, a full-page video fed from a canvas (which also dropped rendering to about 14 fps). |
| Same LG OLED, packaged app (`apps/webos`) | Chromium 68 | Both demo games played with an Android phone, no client errors reported. **The screensaver stayed off**: the TV asked every 130 s and the app refused each time (6 of 6 over 13 minutes). |
| Samsung (Tizen) | | Not tested yet. |

So on LG the browser is fine for a quick try, but a game night needs the packaged app below.

Note the two engines on one TV: the packaged app ran on Chromium 68 while the browser on the same set
reported Chromium 79. Test the TV page where it will actually run, and treat the browser's version as an
upper bound, not as the TV's version.

To test another TV, run `npm run probe` and open the printed address in the TV's browser, or open
`/probe/` on the demo server. Results arrive in `logs/probe.jsonl`.

### LG webOS package

`apps/webos` is a small local page that asks the TV not to start the screensaver and shows the TV page
from your server in a frame.

```sh
npm run package -w @tvgame/webos -- --url=http://<server-address>:8787/
```

This writes `apps/webos/dist/com.tvgame.host_0.1.0_all.ipk`. Install it with webOS Dev Manager or
`ares-install` (developer mode or a rooted TV).

Status of that screensaver call: it is not documented by LG. Kodi and other open-source TV apps use it,
and it worked in our test on a rooted LG OLED (see the table above). Whether LG's store review accepts it
is unknown. LG's packaging tool also warns that newer webOS versions expect a `requiredACG` entry in
`appinfo.json` for apps that call system services; the test package does not declare one.

### Other platforms, not built yet

- **Samsung store**: Samsung does not accept apps that load their page from a URL, so a Tizen package has
  to bundle the TV page, built as a single script with no inline scripts. Tizen has a documented call to
  turn the screensaver off.
- **Android TV / Google TV**: no browser on the device, so it needs a small WebView app.
- **Roku, Apple TV**: cannot run web pages at all.


## Shells: what an app can change

`HostShell` (TV) and `ControllerShell` (phone) from `@tvgame/ui` own the connection, the room and the
running game. An app changes how they look and what surrounds a game:

- **Colours.** Every colour the shells use is a CSS custom property (`--tvg-bg`, `--tvg-text`,
  `--tvg-accent`, `--tvg-bar`, `--tvg-popup` and so on, listed at the top of `host.css` and
  `controller.css`). Set them again in a stylesheet loaded after the shell's.
- **The TV lobby.** `<HostShell lobby={MyLobby} />` replaces the built-in lobby screen. The component
  gets the room, the join address and QR code, the games, a one-line hint, and `actions`
  (`selectGame`, `start`) for a remote, keyboard or mouse. See `HostLobbyProps`.
- **The phone's top bar.** `<ControllerShell bar={...} />` adds controls to it, for example a
  full-screen button.
- **Advice on a weak connection.** `<ControllerShell connectionHelpUrl="..." />` adds a link to the
  hint described below.

## Connection quality

Every client measures its own round trip to the server and judges it: `client.link` is `good`,
`slow` (15% or more of the answers in the last 16 seconds took 100 ms or longer) or `bad` (250 ms);
`client.roundTripMs` is the typical round trip; the `link` event fires when the judgement changes.
During a game the shells show it: a small icon in the phone's bar, which opens a few lines of advice
when tapped, and a small notice on the TV. Each device is judged on its own link only.

### Keeping a phone's radio awake

A phone's Wi-Fi radio dozes between packets to save battery, and a tap made while it dozes leaves
late. Steady traffic keeps it awake. On one phone with weak Wi-Fi the typical round trip fell from
39 ms to 10 ms, and the 95th percentile from 139 ms to 48 ms, when it pinged ten times a second.
(One phone, two sessions: a strong hint, not a study.)

The client therefore pings every 100 ms (`playPingIntervalMs`), but only where it helps: on a phone,
during a game, once its ordinary once-a-second measurements show slow answers, and while its player
is using the controls. A phone on good Wi-Fi never does it, and neither does the TV.

## Deploying

One container, one port. It needs WebSocket support and, for phones outside your network, HTTPS.

```sh
docker build -t tvgame .
docker run -p 8080:8080 -e PUBLIC_ORIGIN=https://play.example.com -e TRUST_PROXY=1 tvgame
```

| Variable | Meaning |
| --- | --- |
| `PORT` | Listen port. Default 8787 (8080 in the container). |
| `PUBLIC_ORIGIN` | Public address, used in join links and QR codes and as the only accepted browser origin. Leave unset on a LAN. |
| `TRUST_PROXY` | Set to `1` behind your own reverse proxy, to read the client address from `X-Forwarded-For`. |
| `LOG_DIR` | Where client error reports go. Default `logs` under the folder the server is started in. |

Put a TLS-terminating proxy in front (Caddy does this with two lines of config). Keep TLS 1.2 enabled:
LG sets from 2018 and 2019 do not speak TLS 1.3, and whether older TVs trust a given certificate authority
is only settled by opening the HTTPS address on the TV. `/probe/` on the deployed server is the quick test.

Rooms live in the memory of one process. Restarting the server ends running games, and running several
instances needs routing by room code, which is not built.

## Limits and safety defaults

All adjustable through `createRoomServer({ limits })`.

- 16 players and 4 screens per room; 2000 rooms per server.
- 30 messages per second per connection (burst 60); 16 KiB per message.
- Per address and minute: 12 new rooms, 20 failed joins (stops code guessing).
- Rooms close 10 minutes after the last connection leaves, and after 3 hours at most.
- Player names are cleaned and always rendered as text. No accounts, no personal data stored.

## Not in scope yet

Twitch action games, sounds, accounts, saved rooms across restarts, more than one server instance, and
polish of the demo games.

On speed: every input travels phone, server, TV, and the server sends a fresh view after each step. That
suits games that move in steps of about 100 ms or slower, like the snake demo. A game that needs input
to show within a frame or two needs a different transport and is not covered.

## License

MIT. See [LICENSE](LICENSE).
