import type { ControllerGame, GameHandle } from '@tvgame/client'
import { COLORS, MAX_POINTS, PAD_HEIGHT, PAD_WIDTH, WIDTHS } from './contract.ts'
import type { PicContract, PicPlayerView } from './contract.ts'
import { clearPad, createPad, drawSegment, el, empty } from './draw.ts'

type Game = GameHandle<PicContract, 'player'>

/** One screen of the controller. Rebuilt when the phase or role changes, updated in place otherwise. */
interface Screen {
  update(view: PicPlayerView): void
  destroy(): void
}

const COLOR_NAMES = ['Black', 'Red', 'Blue', 'Green', 'Yellow', 'Purple', 'Eraser']
const WIDTH_NAMES = ['Thin', 'Medium', 'Thick']
/** How often buffered points are sent, in ms. About 20 messages a second while the finger moves. */
const SEND_EVERY_MS = 50
/** Pad units a finger must travel before a new point is recorded. */
const MIN_STEP = 3

function ordinal(n: number): string {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${n}th`
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
}

function countdown(game: Game, node: HTMLElement, read: () => number): () => void {
  const tick = (): void => {
    const endsAt = read()
    node.textContent = endsAt > 0 ? `${Math.max(0, Math.ceil((endsAt - game.serverNow()) / 1000))}s` : ''
  }
  tick()
  const timer = setInterval(tick, 250)
  return () => clearInterval(timer)
}

function messageScreen(root: HTMLElement, lines: (view: PicPlayerView) => [string, string]): Screen {
  const box = el('div', 'picc-center')
  const big = el('p', 'picc-big')
  const small = el('p', 'picc-small')
  box.appendChild(big)
  box.appendChild(small)
  root.appendChild(box)
  return {
    update(view) {
      const [first, second] = lines(view)
      big.textContent = first
      small.textContent = second
    },
    destroy() {},
  }
}

function chooseScreen(root: HTMLElement, game: Game): Screen {
  const box = el('div', 'picc-choose')
  const head = el('p', 'picc-big', 'Pick a word to draw')
  const timer = el('p', 'picc-small')
  const list = el('div', 'picc-options')
  box.appendChild(head)
  box.appendChild(timer)
  box.appendChild(list)
  root.appendChild(box)
  let endsAt = 0
  let shown = ''
  const stop = countdown(game, timer, () => endsAt)
  return {
    update(view) {
      if (view.phase !== 'choosing' || view.role !== 'draw') return
      endsAt = view.endsAt
      const key = view.options.join('|')
      if (key === shown) return
      shown = key
      empty(list)
      view.options.forEach((word, index) => {
        const button = el('button', 'picc-option', word)
        button.type = 'button'
        button.addEventListener('click', () => game.act('choose', { index }))
        list.appendChild(button)
      })
    },
    destroy: stop,
  }
}

function drawScreen(root: HTMLElement, game: Game): Screen {
  const box = el('div', 'picc-draw')
  const head = el('div', 'picc-head')
  const word = el('span', 'picc-word')
  word.setAttribute('data-testid', 'pic-word')
  const timer = el('span', 'picc-timer')
  head.appendChild(word)
  head.appendChild(timer)
  const pad = createPad()
  pad.canvas.className = 'picc-pad'
  pad.canvas.setAttribute('data-testid', 'pic-pad')
  pad.canvas.setAttribute('role', 'img')
  pad.canvas.setAttribute('aria-label', 'Drawing pad')
  const tools = el('div', 'picc-tools')
  box.appendChild(head)
  box.appendChild(pad.canvas)
  box.appendChild(tools)
  root.appendChild(box)

  let color = 0
  let width = 1
  let strokeId = 0
  let activePointer: number | null = null
  /** Points recorded but not yet sent. Starts with the last sent point so pieces of a stroke join up. */
  let pending: number[] = []
  let unsentDot = false
  let lastX = 0
  let lastY = 0

  const flush = (): void => {
    // Only the carried-over joining point is left: nothing new to send.
    if (pending.length < 2 || (pending.length === 2 && !unsentDot)) return
    game.act('stroke', { id: strokeId, color, width, points: pending })
    unsentDot = false
    pending = [lastX, lastY]
  }
  const sender = setInterval(flush, SEND_EVERY_MS)

  const toPad = (event: PointerEvent): [number, number] => {
    const rect = pad.canvas.getBoundingClientRect()
    const x = Math.round(((event.clientX - rect.left) / rect.width) * PAD_WIDTH)
    const y = Math.round(((event.clientY - rect.top) / rect.height) * PAD_HEIGHT)
    return [Math.min(PAD_WIDTH, Math.max(0, x)), Math.min(PAD_HEIGHT, Math.max(0, y))]
  }

  const onDown = (event: PointerEvent): void => {
    // One finger draws. A second touch must not start a second stroke or steal the first.
    if (activePointer !== null) return
    event.preventDefault()
    activePointer = event.pointerId
    try {
      pad.canvas.setPointerCapture(event.pointerId)
    } catch {
      /* capture is a nicety; drawing works without it */
    }
    strokeId++
    const [x, y] = toPad(event)
    lastX = x
    lastY = y
    pending = [x, y]
    unsentDot = true
    // Draw at once; waiting for a server echo would make the pen feel laggy.
    drawSegment(pad.ctx, { s: strokeId, c: color, w: width, p: [x, y] })
  }

  const onMove = (event: PointerEvent): void => {
    if (event.pointerId !== activePointer) return
    event.preventDefault()
    // Browsers merge fast pointer moves into one event per frame; the coalesced list has the full path.
    const coalesced = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : []
    const samples = coalesced.length > 0 ? coalesced : [event]
    for (const sample of samples) {
      const [x, y] = toPad(sample)
      if (Math.abs(x - lastX) < MIN_STEP && Math.abs(y - lastY) < MIN_STEP) continue
      drawSegment(pad.ctx, { s: strokeId, c: color, w: width, p: [lastX, lastY, x, y] })
      pending.push(x, y)
      lastX = x
      lastY = y
      if (pending.length >= MAX_POINTS) flush()
    }
  }

  const onUp = (event: PointerEvent): void => {
    if (event.pointerId !== activePointer) return
    flush()
    activePointer = null
    pending = []
  }

  pad.canvas.addEventListener('pointerdown', onDown)
  pad.canvas.addEventListener('pointermove', onMove)
  pad.canvas.addEventListener('pointerup', onUp)
  pad.canvas.addEventListener('pointercancel', onUp)

  // ----- tools -----
  const colorButtons: HTMLButtonElement[] = []
  const widthButtons: HTMLButtonElement[] = []
  const refreshTools = (): void => {
    colorButtons.forEach((button, index) => button.setAttribute('aria-pressed', String(index === color)))
    widthButtons.forEach((button, index) => button.setAttribute('aria-pressed', String(index === width)))
  }
  const colors = el('div', 'picc-row')
  COLORS.forEach((value, index) => {
    const button = el('button', 'picc-color')
    button.type = 'button'
    button.style.background = value
    button.setAttribute('aria-label', COLOR_NAMES[index] ?? `Colour ${index + 1}`)
    button.addEventListener('click', () => {
      flush()
      color = index
      refreshTools()
    })
    colorButtons.push(button)
    colors.appendChild(button)
  })
  const row = el('div', 'picc-row')
  WIDTHS.forEach((_, index) => {
    const button = el('button', 'picc-tool', WIDTH_NAMES[index] ?? `Size ${index + 1}`)
    button.type = 'button'
    button.addEventListener('click', () => {
      flush()
      width = index
      refreshTools()
    })
    widthButtons.push(button)
    row.appendChild(button)
  })
  const clear = el('button', 'picc-tool picc-tool-clear', 'Clear')
  clear.type = 'button'
  clear.addEventListener('click', () => {
    pending = []
    activePointer = null
    clearPad(pad.ctx)
    game.act('clear')
  })
  row.appendChild(clear)
  tools.appendChild(colors)
  tools.appendChild(row)
  refreshTools()

  let endsAt = 0
  const stop = countdown(game, timer, () => endsAt)
  return {
    update(view) {
      if (view.phase !== 'drawing' || view.role !== 'draw') return
      endsAt = view.endsAt
      word.textContent = `Draw: ${view.word}`
    },
    destroy() {
      stop()
      clearInterval(sender)
      flush()
    },
  }
}

function guessScreen(root: HTMLElement, game: Game): Screen {
  const box = el('div', 'picc-guess')
  const who = el('p', 'picc-small')
  const hint = el('p', 'picc-hint')
  const timer = el('p', 'picc-small')
  const form = el('form', 'picc-form')
  const input = el('input', 'picc-input')
  input.type = 'text'
  input.maxLength = 40
  input.autocomplete = 'off'
  input.setAttribute('autocapitalize', 'off')
  input.setAttribute('autocorrect', 'off')
  input.setAttribute('enterkeyhint', 'send')
  input.setAttribute('aria-label', 'Your guess')
  input.placeholder = 'Your guess'
  const send = el('button', 'picc-send', 'Guess')
  send.type = 'submit'
  form.appendChild(input)
  form.appendChild(send)
  const status = el('p', 'picc-status')
  status.setAttribute('role', 'status')
  for (const node of [who, hint, timer, form, status]) box.appendChild(node)
  root.appendChild(box)

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const text = input.value.trim()
    if (!text) return
    game.act('guess', { text })
    input.value = ''
    input.focus()
  })

  let endsAt = 0
  const stop = countdown(game, timer, () => endsAt)
  return {
    update(view) {
      if (view.phase !== 'drawing' || view.role !== 'guess') return
      endsAt = view.endsAt
      who.textContent = `${view.drawer} is drawing. Watch the TV.`
      hint.textContent = view.hint
      form.style.display = view.guessed ? 'none' : ''
      status.textContent = view.guessed ? 'You got it!' : view.lastGuess ? `Not "${view.lastGuess}". Try again.` : ''
      status.className = view.guessed ? 'picc-status picc-status-good' : 'picc-status'
    },
    destroy: stop,
  }
}

function screenFor(root: HTMLElement, game: Game, view: PicPlayerView): Screen {
  if (view.phase === 'choosing' && view.role === 'draw') return chooseScreen(root, game)
  if (view.phase === 'drawing' && view.role === 'draw') return drawScreen(root, game)
  if (view.phase === 'drawing') return guessScreen(root, game)
  return messageScreen(root, (current) => {
    if (current.phase === 'choosing' && current.role === 'guess') return [`${current.drawer} is picking a word`, 'Get ready to guess.']
    if (current.phase === 'reveal') return [`It was: ${current.word}`, `${current.gained > 0 ? `+${current.gained}, ` : ''}${current.score} points`]
    if (current.phase === 'final') return [`${ordinal(current.rank)} of ${current.of}`, `${current.score} points`]
    return ['', '']
  })
}

/** Pictionary on the phone: word choice and drawing pad for the drawer, a guess box for everyone else. */
export const controller: ControllerGame<PicContract> = {
  mount(element, game) {
    const root = el('div', 'picc')
    element.appendChild(root)
    let screen: Screen | null = null
    let shown = ''
    const offView = game.onView((view) => {
      const key = `${view.phase}:${'role' in view ? view.role : ''}`
      if (key !== shown || !screen) {
        screen?.destroy()
        empty(root)
        shown = key
        screen = screenFor(root, game, view)
      }
      screen.update(view)
    })
    return () => {
      offView()
      screen?.destroy()
      if (root.parentNode) root.parentNode.removeChild(root)
    }
  },
}
