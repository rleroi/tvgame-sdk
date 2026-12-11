// The pages that show this game type-check its source without this package's own settings, so the file says here what an .svg import is.
// oxlint-disable-next-line typescript/triple-slash-reference
/// <reference path="./svg.d.ts" />
/**
 * The game's pictures: SVG files in ./art, turned into ready-to-draw bitmaps once, when the game opens.
 * Drawing a bitmap is cheap on an old TV; drawing an SVG sixty times a second is not.
 *
 * To restyle the game, edit the SVG files. Keep each file's size and viewBox, and the notes in its first comment.
 */
import birdBaseUrl from './art/bird-base.svg'
import birdEyesOutUrl from './art/bird-eyes-out.svg'
import birdEyesUrl from './art/bird-eyes.svg'
import birdWingUrl from './art/bird-wing.svg'
import gateBodyUrl from './art/gate-body.svg'
import gateCapUrl from './art/gate-cap.svg'
import groundUrl from './art/ground.svg'
import hillsUrl from './art/hills.svg'
import skyUrl from './art/sky.svg'
import { FLOOR_Y, GATE_W, WORLD_H, WORLD_W } from './contract.ts'

/** Size of every bird layer in world units, and where the middle of the body sits inside it. */
export const BIRD_BOX_W = 56
export const BIRD_BOX_H = 48
/** The wing's shoulder, relative to the middle of the body: the point it turns around when it flaps. */
export const WING_PIVOT_X = -1
export const WING_PIVOT_Y = 3
/** The rim at a gate's opening: a little wider than the column, and this high. */
/** The column picture is one tile this high; the game repeats it to fill any height. */
export const GATE_TILE_H = 40
export const CAP_W = 68
export const CAP_H = 14
export const GROUND_TILE_W = 48
export const HILLS_W = 960
export const HILLS_H = 120

/** Something `drawImage` accepts. */
export type Sprite = HTMLCanvasElement

export interface BirdSprites {
  base: Sprite
  wing: Sprite
}

export interface Art {
  sky: Sprite
  /** One repeat of the hills. */
  hills: Sprite
  /** A strip one tile wider than the world, so it can slide by a tile and still cover the screen. */
  ground: Sprite
  /** One tile of a gate column. */
  gateBody: Sprite
  gateCap: Sprite
  eyes: Sprite
  eyesOut: Sprite
  /** Body and wing in a player's colour. Made on first use, then kept. */
  bird(color: string): BirdSprites
}

function load(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error(`could not load ${url}`))
    image.src = url
  })
}

function canvasOf(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(width)
  canvas.height = Math.ceil(height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no 2d canvas')
  return [canvas, ctx]
}

/** Draws an image into a bitmap of `width` x `height` world units, at `pixels` canvas pixels per unit. */
function bitmap(image: HTMLImageElement, width: number, height: number, pixels: number): Sprite {
  const [canvas, ctx] = canvasOf(width * pixels, height * pixels)
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

/**
 * A copy of a grey-scale image in one colour: white turns into the colour, grey into a darker shade of it,
 * black stays black. What was transparent stays transparent.
 */
function tinted(image: HTMLImageElement, color: string, width: number, height: number, pixels: number): Sprite {
  const [canvas, ctx] = canvasOf(width * pixels, height * pixels)
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  ctx.globalCompositeOperation = 'multiply'
  ctx.fillStyle = color
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  // The fill also coloured the empty space around the picture; keep only what lies inside its outline.
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

/**
 * Loads every picture. `pixels` is how many canvas pixels one world unit takes on the screen.
 * Rejects if a file does not load; the TV view then keeps drawing plain shapes.
 */
export function loadArt(pixels: number): Promise<Art> {
  const urls = [skyUrl, hillsUrl, groundUrl, gateBodyUrl, gateCapUrl, birdBaseUrl, birdWingUrl, birdEyesUrl, birdEyesOutUrl]
  return Promise.all(urls.map(load)).then(([sky, hills, groundTile, gateBody, gateCap, birdBase, birdWing, eyes, eyesOut]) => {
    const [ground, groundCtx] = canvasOf((WORLD_W + GROUND_TILE_W) * pixels, (WORLD_H - FLOOR_Y) * pixels)
    for (let x = 0; x < WORLD_W + GROUND_TILE_W; x += GROUND_TILE_W) {
      groundCtx.drawImage(groundTile!, x * pixels, 0, GROUND_TILE_W * pixels, ground.height)
    }
    // Birds turn as they fly, so their bitmaps hold twice the detail: a turned picture needs the spare pixels to stay sharp.
    const birdPixels = pixels * 2
    const birds = new Map<string, BirdSprites>()
    return {
      sky: bitmap(sky!, WORLD_W, FLOOR_Y, pixels),
      hills: bitmap(hills!, HILLS_W, HILLS_H, pixels),
      ground,
      gateBody: bitmap(gateBody!, GATE_W, GATE_TILE_H, pixels),
      gateCap: bitmap(gateCap!, CAP_W, CAP_H, pixels),
      eyes: bitmap(eyes!, BIRD_BOX_W, BIRD_BOX_H, birdPixels),
      eyesOut: bitmap(eyesOut!, BIRD_BOX_W, BIRD_BOX_H, birdPixels),
      bird(color) {
        let sprites = birds.get(color)
        if (!sprites) {
          sprites = {
            base: tinted(birdBase!, color, BIRD_BOX_W, BIRD_BOX_H, birdPixels),
            wing: tinted(birdWing!, color, BIRD_BOX_W, BIRD_BOX_H, birdPixels),
          }
          birds.set(color, sprites)
        }
        return sprites
      },
    }
  })
}
