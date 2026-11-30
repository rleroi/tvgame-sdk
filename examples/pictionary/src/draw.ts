import { COLORS, PAD_HEIGHT, PAD_WIDTH, PAPER, WIDTHS } from './contract.ts'
import type { Segment } from './contract.ts'

/** Shared by the TV and the drawer's phone, so both show the same picture. Canvas 2D only: runs on old TV engines. */

export function createPad(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas')
  // Fixed backing store; CSS scales it. Keeps drawing cost the same on a 4K TV and a small phone.
  canvas.width = PAD_WIDTH
  canvas.height = PAD_HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas 2d is not available')
  clearPad(ctx)
  return { canvas, ctx }
}

export function clearPad(ctx: CanvasRenderingContext2D): void {
  ctx.fillStyle = PAPER
  ctx.fillRect(0, 0, PAD_WIDTH, PAD_HEIGHT)
}

export function drawSegment(ctx: CanvasRenderingContext2D, segment: Segment): void {
  const color = COLORS[segment.c] ?? COLORS[0]
  const width = WIDTHS[segment.w] ?? WIDTHS[0]
  const p = segment.p
  if (p.length < 2) return
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = width
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  if (p.length === 2) {
    ctx.arc(p[0]!, p[1]!, width / 2, 0, Math.PI * 2)
    ctx.fill()
    return
  }
  ctx.moveTo(p[0]!, p[1]!)
  for (let i = 2; i + 1 < p.length; i += 2) ctx.lineTo(p[i]!, p[i + 1]!)
  ctx.stroke()
}

/** Creates an element with a class and optional text. Text always goes in as text, never as HTML. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

export function empty(node: HTMLElement): void {
  while (node.firstChild) node.removeChild(node.firstChild)
}
