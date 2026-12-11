import type { HostGame } from '@tvgame/client'
import { preactGame, useCountdown } from '@tvgame/ui'
import type { GameProps } from '@tvgame/ui'
import type { JSX } from 'preact'
import { useEffect, useRef } from 'preact/hooks'
import { BIRD_BOX_H, BIRD_BOX_W, CAP_H, CAP_W, GATE_TILE_H, GROUND_TILE_W, HILLS_H, HILLS_W, loadArt, WING_PIVOT_X, WING_PIVOT_Y } from './art.ts'
import type { Art } from './art.ts'
import { BIRD_COLORS, BIRD_R, FLOOR_Y, fly, GATE_W, HIT_R, TICK_MS, WORLD_H, WORLD_W } from './contract.ts'
import type { BirdInfo, FlapContract, FlapHostView } from './contract.ts'

/** Canvas pixels per world unit. 960 x 480 units give a 1728 x 864 backing store: the safe area of a 1080p TV, one to one. */
const SCALE = 1.8
/** The TV draws at most this far past the last server step. If steps stop arriving, the picture waits instead of guessing on. */
const MAX_AHEAD_MS = TICK_MS * 2
/** The hills are far away: they pass at this fraction of the speed of the gates. */
const HILLS_DRIFT = 0.25
const SKY = '#9bdcff'
const GROUND = '#e0a85a'
const GROUND_EDGE = '#6fd14a'
const GATE = '#4fb548'
const GATE_RIM = '#ffc13b'
const INK = '#0f1220'
const PALE = '#f2f4fb'
const NAME_FONT = 'bold 17px Arial, sans-serif'
const MAX_NAME = 10

/**
 * The pictures from ./art, once they have loaded. Until then, and on a TV that cannot load them,
 * the game is drawn with plain shapes: it must be playable either way.
 */
let art: Art | null = null
let artAsked = false
function wantArt(): void {
  if (artAsked) return
  artAsked = true
  loadArt(SCALE).then(
    (loaded) => {
      art = loaded
    },
    () => {},
  )
}

function colorOf(n: number): string {
  return BIRD_COLORS[(n - 1) % BIRD_COLORS.length] ?? BIRD_COLORS[0]
}

function shortName(name: string): string {
  return name.length > MAX_NAME ? `${name.slice(0, MAX_NAME - 1)}…` : name
}

/** Where a bird is `ahead` seconds after the step in the view. */
function placeOf(bird: BirdInfo, view: FlapHostView, ahead: number, now: number): { x: number; y: number; vy: number } {
  if (!bird.alive) {
    const [y, vy] = fly(bird.y, bird.vy, ahead)
    return { x: bird.x - view.speed * ahead, y: Math.min(FLOOR_Y - HIT_R, y), vy }
  }
  // Nothing moves outside a running round; a gentle bob shows the bird is still in the air.
  if (view.phase !== 'running') return { x: bird.x, y: bird.y + Math.sin(now / 280 + bird.n) * 4, vy: 0 }
  const [y, vy] = fly(bird.y, bird.vy, ahead)
  return { x: bird.x, y: Math.max(HIT_R, y), vy }
}

/** How far the wing is lifted, in radians: beating while the bird climbs or hovers, held up while it falls. */
function wingAngle(bird: BirdInfo, vy: number, hovering: boolean, now: number): number {
  if (!bird.alive) return 0.2
  if (hovering) return Math.sin(now / 90 + bird.n) * 0.6
  return vy < 40 ? Math.sin(now / 45 + bird.n) * 0.8 : 0.6
}

/** The bird from its three layers: body in the player's colour, wing in the same colour turned around its shoulder, eyes on top. */
function drawBirdArt(ctx: CanvasRenderingContext2D, pictures: Art, bird: BirdInfo, wing: number): void {
  const sprites = pictures.bird(colorOf(bird.n))
  const left = -BIRD_BOX_W / 2
  const top = -BIRD_BOX_H / 2
  ctx.drawImage(sprites.base, left, top, BIRD_BOX_W, BIRD_BOX_H)
  ctx.save()
  ctx.translate(WING_PIVOT_X, WING_PIVOT_Y)
  ctx.rotate(wing)
  ctx.drawImage(sprites.wing, left - WING_PIVOT_X, top - WING_PIVOT_Y, BIRD_BOX_W, BIRD_BOX_H)
  ctx.restore()
  ctx.drawImage(bird.alive ? pictures.eyes : pictures.eyesOut, left, top, BIRD_BOX_W, BIRD_BOX_H)
}

/** The bird as plain shapes, for when the pictures are not there. */
function drawBirdPlain(ctx: CanvasRenderingContext2D, bird: BirdInfo, wing: number): void {
  ctx.fillStyle = colorOf(bird.n)
  ctx.beginPath()
  ctx.arc(0, 0, BIRD_R, 0, Math.PI * 2)
  ctx.fill()
  ctx.beginPath()
  ctx.moveTo(-BIRD_R + 2, -4)
  ctx.lineTo(-BIRD_R - 8, -8)
  ctx.lineTo(-BIRD_R - 6, 3)
  ctx.lineTo(-BIRD_R + 2, 4)
  ctx.fill()
  ctx.fillStyle = PALE
  ctx.beginPath()
  ctx.moveTo(BIRD_R - 2, -4)
  ctx.lineTo(BIRD_R + 8, 0.5)
  ctx.lineTo(BIRD_R - 2, 5)
  ctx.fill()
  ctx.beginPath()
  ctx.arc(5, -4.5, 3.6, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = INK
  ctx.beginPath()
  ctx.arc(6.2, -4.5, 1.7, 0, Math.PI * 2)
  ctx.fill()
  ctx.globalAlpha *= 0.3
  ctx.beginPath()
  ctx.moveTo(-8, 1)
  ctx.lineTo(3, 1)
  ctx.lineTo(-4, wing > 0 ? -9 : 10)
  ctx.fill()
}

/**
 * The name rides above the bird while it flies. Neighbours alternate between two heights, so names side by side
 * do not run into each other. Right under the top of the sky there is no room above, so the name hangs below.
 */
function drawName(ctx: CanvasRenderingContext2D, bird: BirdInfo, at: { x: number; y: number }): void {
  const lift = bird.n % 2 === 0 ? 20 : 0
  const above = at.y - BIRD_R - 12 - lift
  const y = above < 18 ? at.y + BIRD_R + 26 + lift : above
  ctx.font = NAME_FONT
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.lineJoin = 'round'
  ctx.lineWidth = 5
  ctx.strokeStyle = INK
  ctx.strokeText(shortName(bird.name), at.x, y)
  ctx.fillStyle = colorOf(bird.n)
  ctx.fillText(shortName(bird.name), at.x, y)
}

function drawBird(ctx: CanvasRenderingContext2D, bird: BirdInfo, at: { x: number; y: number; vy: number }, hovering: boolean, now: number): void {
  ctx.save()
  ctx.globalAlpha = bird.alive ? 1 : 0.5
  ctx.translate(at.x, at.y)
  // Nose up while rising, nose down while falling. A crashed bird lies on its back.
  ctx.rotate(bird.alive ? Math.max(-0.45, Math.min(1.1, at.vy / 420)) : Math.PI)
  const wing = wingAngle(bird, at.vy, hovering, now)
  if (art) drawBirdArt(ctx, art, bird, wing)
  else drawBirdPlain(ctx, bird, wing)
  ctx.restore()
}

/** One gate: a column from the top down to the opening and one from the opening down to the ground. */
function drawGate(ctx: CanvasRenderingContext2D, x: number, gapY: number, gap: number): void {
  const top = gapY - gap / 2
  const bottom = gapY + gap / 2
  if (!art) {
    ctx.fillStyle = GATE
    ctx.fillRect(x, 0, GATE_W, top)
    ctx.fillRect(x, bottom, GATE_W, FLOOR_Y - bottom)
    ctx.fillStyle = GATE_RIM
    ctx.fillRect(x - 4, top - 10, GATE_W + 8, 10)
    ctx.fillRect(x - 4, bottom, GATE_W + 8, 10)
    return
  }
  // Both columns are drawn the same way, away from the opening: the lower one as it is, the upper one mirrored.
  drawColumn(ctx, art, x, FLOOR_Y - bottom)
  ctx.save()
  ctx.translate(0, top)
  ctx.scale(1, -1)
  ctx.translate(0, -bottom)
  drawColumn(ctx, art, x, top)
  ctx.restore()

  function drawColumn(to: CanvasRenderingContext2D, pictures: Art, left: number, length: number): void {
    // Tiles from just under the rim to the far end; the last one is cut to fit. Each reaches a hair into the next, so no seam shows.
    for (let done = CAP_H - 2; done < length; done += GATE_TILE_H) {
      const part = Math.min(GATE_TILE_H, length - done)
      const tile = pictures.gateBody
      to.drawImage(tile, 0, 0, tile.width, (tile.height * part) / GATE_TILE_H, left, bottom + done, GATE_W, part + (part === GATE_TILE_H ? 0.4 : 0))
    }
    // A bright rim marks the edge of the opening: the part a player has to read from across the room.
    to.drawImage(pictures.gateCap, left - (CAP_W - GATE_W) / 2, bottom, CAP_W, CAP_H)
  }
}

/** Draws one frame: the view's step, moved on by the time that has passed since. Lengths are in world units. */
function draw(canvas: HTMLCanvasElement, view: FlapHostView, now: number): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const ahead = Math.max(0, Math.min(MAX_AHEAD_MS, now - view.at)) / 1000
  const scrolled = view.speed * ahead
  const travelled = view.dist + scrolled
  ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0)

  if (art) {
    ctx.drawImage(art.sky, 0, 0, WORLD_W, FLOOR_Y)
    const hillsX = -((travelled * HILLS_DRIFT) % HILLS_W)
    for (let x = hillsX; x < WORLD_W; x += HILLS_W) ctx.drawImage(art.hills, x, FLOOR_Y - HILLS_H, HILLS_W, HILLS_H)
  } else {
    ctx.fillStyle = SKY
    ctx.fillRect(0, 0, WORLD_W, WORLD_H)
  }

  for (let i = 0; i + 2 < view.gates.length; i += 3) drawGate(ctx, view.gates[i]! - scrolled, view.gates[i + 1]!, view.gates[i + 2]!)

  // The ground slides by with the gates, so the speed can be seen even between two of them.
  const groundX = -(travelled % GROUND_TILE_W)
  if (art) {
    ctx.drawImage(art.ground, groundX, FLOOR_Y, WORLD_W + GROUND_TILE_W, WORLD_H - FLOOR_Y)
  } else {
    ctx.fillStyle = GROUND
    ctx.fillRect(0, FLOOR_Y, WORLD_W, WORLD_H - FLOOR_Y)
    ctx.fillStyle = GROUND_EDGE
    ctx.fillRect(0, FLOOR_Y, WORLD_W, 3)
    for (let x = groundX; x < WORLD_W; x += GROUND_TILE_W) ctx.fillRect(x, FLOOR_Y + 14, 22, 4)
  }

  const onBoard = view.birds.filter((bird) => bird.onBoard)
  const hovering = view.phase !== 'running'
  const places = onBoard.map((bird) => placeOf(bird, view, ahead, now))
  // Crashed birds first, so the ones still flying are never hidden behind them.
  for (const flying of [false, true]) {
    onBoard.forEach((bird, index) => {
      if (bird.alive === flying) drawBird(ctx, bird, places[index]!, hovering, now)
    })
  }
  // Names last, on top of every bird, and only for birds in the air. Crashed birds pile up against the gate
  // that stopped them; their names would only smear, and the score bar shows who is out.
  onBoard.forEach((bird, index) => {
    if (bird.alive) drawName(ctx, bird, places[index]!)
  })
}

function overlayText(view: FlapHostView, seconds: number): string | null {
  if (view.phase === 'countdown') return seconds > 0 ? String(seconds) : 'Go'
  if (view.phase === 'roundOver') return view.winner ? `${view.winner} flew furthest` : 'Round over'
  return null
}

function FlapHost({ game, view }: GameProps<FlapContract, 'host'>): JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  const latest = useRef(view)
  latest.current = view
  const seconds = useCountdown(game, view.phase === 'countdown' ? view.startsAt : null)
  const final = view.phase === 'final'

  // The server steps 20 times a second; the TV redraws every frame and moves everything on in between.
  useEffect(() => {
    if (final) return
    wantArt()
    let frame = 0
    const loop = (): void => {
      if (canvas.current) draw(canvas.current, latest.current, game.serverNow())
      frame = requestAnimationFrame(loop)
    }
    // The first picture is drawn at once: a TV page in the background gets no animation frames.
    loop()
    return () => cancelAnimationFrame(frame)
  }, [game, final])

  if (final) {
    const ranked = view.birds.slice().sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    return (
      <div class="flp">
        <div class="flp-title">Distance flown in {view.rounds} rounds</div>
        <ol class="flp-final">
          {ranked.map((bird) => (
            <li key={bird.id} class="flp-final-row">
              <span class="flp-dot" style={{ background: colorOf(bird.n) }} />
              <span class="flp-final-name">{bird.name}</span>
              <span class="flp-final-score">{bird.score} m</span>
            </li>
          ))}
        </ol>
      </div>
    )
  }

  const overlay = overlayText(view, seconds)
  return (
    <div class="flp">
      <div class={`flp-top${view.birds.length > 5 ? ' flp-top-many' : ''}`}>
        <span class="flp-round">
          Round {view.round} of {view.rounds}
        </span>
        {view.birds.map((bird) => (
          // Only long names give way when the bar is full: a chip shrinks in proportion to the letters it can spare.
          <span key={bird.id} class={`flp-chip${bird.alive ? '' : ' flp-chip-out'}`} style={{ flexShrink: Math.max(0, bird.name.length - 4) }}>
            <span class="flp-dot" style={{ background: colorOf(bird.n) }} />
            <span class="flp-chip-name">{bird.name}</span>
            <span class="flp-chip-score">{bird.score} m</span>
          </span>
        ))}
      </div>
      <div class="flp-board">
        <canvas ref={canvas} class="flp-canvas" width={WORLD_W * SCALE} height={WORLD_H * SCALE} data-testid="flap-canvas" />
        {overlay !== null && (
          <div class={`flp-overlay${view.phase === 'roundOver' ? ' flp-overlay-text' : ''}`} data-testid="flap-overlay">
            {overlay}
          </div>
        )}
      </div>
    </div>
  )
}

export const host: HostGame<FlapContract> = preactGame(FlapHost)
