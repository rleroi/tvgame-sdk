import type { HostGame } from '@tvgame/client'
import type { PicContract, PicHostView, PicScore, Segment } from './contract.ts'
import { clearPad, createPad, drawSegment, el, empty } from './draw.ts'

/** Segments painted per animation frame. Spreads a full replay over several frames so a slow TV stays responsive. */
const SEGMENTS_PER_FRAME = 60

/**
 * Pictionary on the TV, written against plain DOM and canvas with no UI library,
 * to show that the SDK's game contract does not depend on one.
 */
export const host: HostGame<PicContract> = {
  mount(element, game) {
    const root = el('div', 'pic')
    const board = el('div', 'pic-board')
    const pad = createPad()
    pad.canvas.className = 'pic-canvas'
    pad.canvas.setAttribute('data-testid', 'pic-canvas')
    const overlay = el('div', 'pic-overlay')
    board.appendChild(pad.canvas)
    board.appendChild(overlay)

    const side = el('div', 'pic-side')
    const turn = el('div', 'pic-turn')
    const drawer = el('div', 'pic-drawer')
    const hint = el('div', 'pic-hint')
    hint.setAttribute('data-testid', 'pic-hint')
    const timer = el('div', 'pic-timer')
    const scores = el('ul', 'pic-scores')
    const feed = el('ul', 'pic-feed')
    for (const node of [turn, drawer, hint, timer, scores, feed]) side.appendChild(node)
    root.appendChild(board)
    root.appendChild(side)
    element.appendChild(root)

    // ----- drawing: only ever append, never redraw history per frame -----
    let queue: Segment[] = []
    let frame = 0
    const paint = (): void => {
      frame = 0
      const batch = queue.splice(0, SEGMENTS_PER_FRAME)
      for (const segment of batch) drawSegment(pad.ctx, segment)
      if (queue.length > 0) frame = requestAnimationFrame(paint)
    }
    const offStream = game.onStream('canvas', (items, reset) => {
      if (reset) {
        queue = []
        clearPad(pad.ctx)
      }
      for (const item of items) queue.push(item)
      if (queue.length > 0 && frame === 0) frame = requestAnimationFrame(paint)
    })

    // ----- state from views -----
    let endsAt = 0
    const tick = (): void => {
      timer.textContent = endsAt > 0 ? String(Math.max(0, Math.ceil((endsAt - game.serverNow()) / 1000))) : ''
    }
    const clock = setInterval(tick, 250)

    const renderScores = (list: PicScore[], guessed: string[]): void => {
      empty(scores)
      for (const entry of list) {
        const row = el('li', 'pic-score')
        row.appendChild(el('span', 'pic-score-name', entry.name))
        if (guessed.indexOf(entry.name) >= 0) row.appendChild(el('span', 'pic-score-got', 'got it'))
        if (entry.gained > 0) row.appendChild(el('span', 'pic-score-gain', `+${entry.gained}`))
        row.appendChild(el('span', 'pic-score-points', String(entry.score)))
        scores.appendChild(row)
      }
    }

    const render = (view: PicHostView): void => {
      root.setAttribute('data-phase', view.phase)
      endsAt = view.phase === 'choosing' || view.phase === 'drawing' ? view.endsAt : 0
      tick()
      empty(feed)
      if (view.phase === 'final') {
        turn.textContent = 'Final scores'
        drawer.textContent = ''
        hint.textContent = ''
        overlay.textContent = view.scores.length > 0 ? `${view.scores[0]!.name} wins` : 'Game over'
        overlay.style.display = ''
        renderScores(view.scores, [])
        return
      }
      turn.textContent = `Turn ${view.turn} of ${view.turns}`
      if (view.phase === 'choosing') {
        drawer.textContent = `${view.drawer} draws next`
        hint.textContent = ''
        overlay.textContent = `${view.drawer} is picking a word`
        overlay.style.display = ''
        renderScores(view.scores, [])
        return
      }
      if (view.phase === 'reveal') {
        drawer.textContent = `${view.drawer} drew`
        hint.textContent = view.word
        overlay.textContent = `It was: ${view.word}`
        overlay.style.display = ''
        renderScores(view.scores, [])
        return
      }
      drawer.textContent = `${view.drawer} is drawing`
      hint.textContent = view.hint
      overlay.style.display = 'none'
      renderScores(view.scores, view.guessed)
      for (const guess of view.feed) feed.appendChild(el('li', 'pic-guess', `${guess.name}: ${guess.text}`))
    }
    const offView = game.onView(render)

    // A correct guess flashes the board edge. Purely decorative, so it is an event, not state.
    let flash: ReturnType<typeof setTimeout> | undefined
    const offCorrect = game.onEvent('correct', () => {
      board.className = 'pic-board pic-board-flash'
      clearTimeout(flash)
      flash = setTimeout(() => {
        board.className = 'pic-board'
      }, 700)
    })

    return () => {
      offStream()
      offView()
      offCorrect()
      clearInterval(clock)
      clearTimeout(flash)
      if (frame !== 0) cancelAnimationFrame(frame)
      if (root.parentNode) root.parentNode.removeChild(root)
    }
  },
}
