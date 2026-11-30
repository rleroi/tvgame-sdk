import { expect } from '@playwright/test'
import type { Browser, BrowserContext, Page } from '@playwright/test'

export interface Screen {
  context: BrowserContext
  page: Page
  /** Uncaught errors seen on this page. Tests assert it stays empty. */
  errors: string[]
}

export interface Tv extends Screen {
  code: string
  joinUrl: string
}

function watch(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

/** Opens the TV page and waits for the lobby. */
export async function openTv(browser: Browser, viewport = { width: 1920, height: 1080 }): Promise<Tv> {
  const context = await browser.newContext({ viewport })
  const page = await context.newPage()
  const errors = watch(page)
  await page.goto('/')
  const code = page.getByTestId('room-code')
  await expect(code).toHaveText(/^[A-Z]{4}$/)
  return {
    context,
    page,
    errors,
    code: (await code.textContent()) ?? '',
    // The same URL the QR code encodes; a phone camera would open it.
    joinUrl: (await code.getAttribute('data-join-url')) ?? '',
  }
}

/** Opens the join URL on a phone-sized page, enters a name and waits for the lobby. */
export async function joinPhone(browser: Browser, joinUrl: string, name: string): Promise<Screen> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  const errors = watch(page)
  await page.goto(joinUrl)
  await page.getByLabel('Your name').fill(name)
  await page.getByRole('button', { name: 'Join' }).click()
  await expect(page.getByText(`You are in, ${name}`)).toBeVisible()
  return { context, page, errors }
}

/** Number of pixels on a canvas that are not paper white. */
export async function inkOn(page: Page, testId: string): Promise<number> {
  return page.getByTestId(testId).evaluate((node) => {
    const canvas = node as HTMLCanvasElement
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    let ink = 0
    for (let i = 0; i < data.length; i += 4) if (data[i]! < 250 || data[i + 1]! < 250 || data[i + 2]! < 250) ink++
    return ink
  })
}

export async function closeAll(...screens: Screen[]): Promise<void> {
  for (const screen of screens) await screen.context.close()
}

export function expectNoErrors(...screens: Screen[]): void {
  for (const screen of screens) expect(screen.errors).toEqual([])
}

/** Where pixels of one exact colour sit on a canvas, in canvas pixels. Null if there are none. */
export async function colourBox(page: Page, testId: string, rgb: [number, number, number]): Promise<{ count: number; minX: number; minY: number; maxX: number; maxY: number } | null> {
  return page.getByTestId(testId).evaluate((node, [r, g, b]) => {
    const canvas = node as HTMLCanvasElement
    const { data, width } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
    let count = 0
    let minX = Infinity
    let minY = Infinity
    let maxX = -1
    let maxY = -1
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] !== r || data[i + 1] !== g || data[i + 2] !== b) continue
      const x = (i / 4) % width
      const y = Math.floor(i / 4 / width)
      count++
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    return count > 0 ? { count, minX, minY, maxX, maxY } : null
  }, rgb)
}
