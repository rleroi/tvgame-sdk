import { expect, test } from '@playwright/test'
import { closeAll, colourBox, expectNoErrors, inkOn, joinPhone, openTv } from './helpers.ts'
import type { Screen } from './helpers.ts'

const shots = 'test-results/screens'

test('lobby fits a 1280x720 TV and shows a join address', async ({ browser }) => {
  const tv = await openTv(browser, { width: 1280, height: 720 })
  await expect(tv.page.getByText('Scan with your phone camera')).toBeVisible()
  await expect(tv.page.getByRole('img', { name: /QR code to join room/ })).toBeVisible()
  expect(tv.joinUrl).toMatch(new RegExp(`/j/${tv.code}$`))

  // Nothing may spill outside the screen, and the code must sit inside the title-safe area.
  const overflow = await tv.page.evaluate(() => ({
    x: document.documentElement.scrollWidth - window.innerWidth,
    y: document.documentElement.scrollHeight - window.innerHeight,
  }))
  expect(overflow).toEqual({ x: 0, y: 0 })
  const box = (await tv.page.getByTestId('room-code').boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(1280 * 0.05)
  expect(box.x + box.width).toBeLessThanOrEqual(1280 * 0.95)
  expect(box.y + box.height).toBeLessThanOrEqual(720 * 0.95)

  await tv.page.screenshot({ path: `${shots}/lobby-1280.png` })
  expectNoErrors(tv)
  await closeAll(tv)
})

test('a phone can type the address and code instead of scanning', async ({ browser }) => {
  const tv = await openTv(browser)
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  await page.goto('/j')
  await page.getByLabel('Room code').fill('zzzz')
  await page.getByLabel('Your name').fill('Ann')
  await page.getByRole('button', { name: 'Join' }).click()
  await expect(page.getByRole('alert')).toHaveText('No room with that code.')

  await page.getByLabel('Room code').fill(tv.code.toLowerCase())
  await page.getByRole('button', { name: 'Join' }).click()
  await expect(page.getByText('You are in, Ann')).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/j/${tv.code}$`))
  await expect(tv.page.locator('.tvg-player')).toHaveText(['Ann ★'])
  await context.close()
  await closeAll(tv)
})

test('quiz: three phones play a full game on the TV', async ({ browser }) => {
  const tv = await openTv(browser)
  const ann = await joinPhone(browser, tv.joinUrl, 'Ann')
  const bob = await joinPhone(browser, tv.joinUrl, 'Bob')
  const cy = await joinPhone(browser, tv.joinUrl, 'Cy')
  const phones = [ann, bob, cy]

  await expect(tv.page.locator('.tvg-player')).toHaveText(['Ann ★', 'Bob', 'Cy'])
  await expect(tv.page.getByText('Ann starts Quiz from the phone')).toBeVisible()
  await expect(bob.page.getByText('Waiting for Ann to start Quiz.')).toBeVisible()
  await tv.page.screenshot({ path: `${shots}/lobby-1920.png` })

  await ann.page.getByRole('button', { name: 'Start Quiz' }).click()

  for (let round = 1; round <= 5; round++) {
    await expect(tv.page.getByText(`Question ${round} of 5`)).toBeVisible()
    await expect(tv.page.locator('.quiz-choice')).toHaveCount(4)
    if (round === 1) {
      await expect(tv.page.getByText('0 of 3 answered')).toBeVisible()
      await tv.page.screenshot({ path: `${shots}/quiz-question.png` })
      await ann.page.screenshot({ path: `${shots}/quiz-phone-question.png` })
    }
    for (const [index, phone] of phones.entries()) {
      await phone.page.locator('.quizc-choice').nth((round + index) % 4).click()
    }
    // Everyone answered, so the reveal comes at once instead of after the 15 s timer.
    await expect(tv.page.locator('.quiz-foot')).toContainText('Answer:')
    await expect(tv.page.locator('.quiz-choice-right')).toHaveCount(1)
    await expect(ann.page.locator('.quizc-big')).toHaveText(/Correct|Wrong/)
    if (round === 1) {
      await tv.page.screenshot({ path: `${shots}/quiz-reveal.png` })
      await ann.page.screenshot({ path: `${shots}/quiz-phone-reveal.png` })
    }
  }

  await expect(tv.page.getByText('Final scores')).toBeVisible()
  await expect(tv.page.locator('.quiz-score')).toHaveCount(3)
  await expect(ann.page.getByText(/^(1st|2nd|3rd) of 3$/)).toBeVisible()
  await tv.page.screenshot({ path: `${shots}/quiz-final.png` })

  // The first player ends the game; everyone is back in the lobby.
  await ann.page.getByRole('button', { name: 'End game' }).click()
  await ann.page.getByRole('button', { name: 'End for everyone' }).click()
  await expect(tv.page.getByText('Scan with your phone camera')).toBeVisible()
  await expect(bob.page.getByText('You are in, Bob')).toBeVisible()

  expectNoErrors(tv, ...phones)
  await closeAll(tv, ...phones)
})

test('quiz: phone and TV reloads resume, and a latecomer joins mid-game', async ({ browser }) => {
  const tv = await openTv(browser)
  const ann = await joinPhone(browser, tv.joinUrl, 'Ann')
  const bob = await joinPhone(browser, tv.joinUrl, 'Bob')
  await ann.page.getByRole('button', { name: 'Start Quiz' }).click()
  await expect(tv.page.getByText('Question 1 of 5')).toBeVisible()
  const question = await tv.page.getByTestId('quiz-question').textContent()

  // Phone reload: straight back into the game, no name form.
  await bob.page.reload()
  await expect(bob.page.locator('.quizc-choice')).toHaveCount(4)
  await expect(bob.page.locator('.tvc-bar-name')).toHaveText('Bob')

  // Latecomer: the quiz allows joining mid-game.
  const dee = await joinPhoneMidGame(browser, tv.joinUrl, 'Dee')
  await expect(dee.page.locator('.quizc-choice')).toHaveCount(4)
  await expect(tv.page.getByText('0 of 3 answered')).toBeVisible()

  // TV reload: same room, same question.
  await tv.page.reload()
  await expect(tv.page.getByTestId('quiz-question')).toHaveText(question ?? '')
  await expect(tv.page.locator('.tvg-badge')).toContainText(tv.code)

  await bob.page.locator('.quizc-choice').first().click()
  await expect(bob.page.getByText('Locked in: A')).toBeVisible()
  await expect(tv.page.getByText('1 of 3 answered')).toBeVisible()

  expectNoErrors(tv, ann, bob, dee)
  await closeAll(tv, ann, bob, dee)
})

/** Like joinPhone, but the room is mid-game so there is no lobby greeting to wait for. */
async function joinPhoneMidGame(browser: Parameters<typeof joinPhone>[0], joinUrl: string, name: string): Promise<Screen> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(joinUrl)
  await page.getByLabel('Your name').fill(name)
  await page.getByRole('button', { name: 'Join' }).click()
  return { context, page, errors }
}

test('pictionary: drawing reaches the TV, survives a TV reload, and guesses score', async ({ browser }) => {
  const tv = await openTv(browser)
  const ann = await joinPhone(browser, tv.joinUrl, 'Ann')
  const bob = await joinPhone(browser, tv.joinUrl, 'Bob')
  const cy = await joinPhone(browser, tv.joinUrl, 'Cy')
  const phones = [ann, bob, cy]

  await ann.page.getByRole('radio', { name: 'Pictionary' }).click()
  await expect(tv.page.getByText('Ann starts Pictionary from the phone')).toBeVisible()
  await ann.page.getByRole('button', { name: 'Start Pictionary' }).click()
  await expect(tv.page.locator('.pic-overlay')).toContainText('is picking a word')
  await tv.page.screenshot({ path: `${shots}/pictionary-choosing.png` })

  // Whoever was dealt the first turn sees the word choice.
  let drawer: Screen | undefined
  await expect(async () => {
    for (const phone of phones) {
      if (await phone.page.getByText('Pick a word to draw').isVisible()) drawer = phone
    }
    expect(drawer).toBeDefined()
  }).toPass()
  const guessers = phones.filter((phone) => phone !== drawer)

  await drawer!.page.locator('.picc-option').first().click()
  const label = await drawer!.page.getByTestId('pic-word').textContent()
  const word = (label ?? '').replace(/^Draw: /, '')
  expect(word.length).toBeGreaterThan(2)

  // The TV and the guessers get blanks only.
  const hint = await tv.page.getByTestId('pic-hint').textContent()
  expect(hint).toMatch(/^[_ ]+$/)
  for (const guesser of guessers) {
    await expect(guesser.page.locator('.picc-hint')).toHaveText(/^[_ ]+$/)
    expect(await guesser.page.content()).not.toContain(word)
  }
  expect(await tv.page.content()).not.toContain(word)
  expect(await inkOn(tv.page, 'pic-canvas')).toBe(0)

  // Draw a zigzag on the phone.
  const pad = (await drawer!.page.getByTestId('pic-pad').boundingBox())!
  const at = (fx: number, fy: number): [number, number] => [pad.x + pad.width * fx, pad.y + pad.height * fy]
  await drawer!.page.mouse.move(...at(0.2, 0.3))
  await drawer!.page.mouse.down()
  for (const [fx, fy] of [[0.4, 0.7], [0.6, 0.3], [0.8, 0.7]] as const) await drawer!.page.mouse.move(...at(fx, fy), { steps: 12 })
  await drawer!.page.mouse.up()

  expect(await inkOn(drawer!.page, 'pic-pad')).toBeGreaterThan(500)
  await expect.poll(() => inkOn(tv.page, 'pic-canvas')).toBeGreaterThan(500)
  const inkBefore = await inkOn(tv.page, 'pic-canvas')
  await tv.page.screenshot({ path: `${shots}/pictionary-drawing.png` })
  await drawer!.page.screenshot({ path: `${shots}/pictionary-phone-drawing.png` })

  // TV reload mid-round: the picture comes back, exactly once.
  await tv.page.reload()
  await expect.poll(() => inkOn(tv.page, 'pic-canvas')).toBe(inkBefore)

  // A wrong guess shows on the TV; the right one scores and is never shown.
  await guessers[0]!.page.getByLabel('Your guess').fill('a wild guess')
  await guessers[0]!.page.getByRole('button', { name: 'Guess' }).click()
  await expect(tv.page.locator('.pic-guess')).toHaveText([/a wild guess$/])
  await expect(guessers[0]!.page.getByRole('status')).toHaveText('Not "a wild guess". Try again.')

  await guessers[0]!.page.getByLabel('Your guess').fill(word.toUpperCase())
  await guessers[0]!.page.getByLabel('Your guess').press('Enter')
  await expect(guessers[0]!.page.getByText('You got it!')).toBeVisible()
  await expect(tv.page.locator('.pic-score-got')).toHaveCount(1)
  expect(await tv.page.content()).not.toContain(word)
  await guessers[0]!.page.screenshot({ path: `${shots}/pictionary-phone-guessed.png` })

  // Once the last guesser has it, the turn ends and the word is revealed to all.
  await guessers[1]!.page.getByLabel('Your guess').fill(word)
  await guessers[1]!.page.getByRole('button', { name: 'Guess' }).click()
  await expect(tv.page.locator('.pic-overlay')).toHaveText(`It was: ${word}`)
  await expect(tv.page.locator('.pic-score-gain')).toHaveCount(3)
  await tv.page.screenshot({ path: `${shots}/pictionary-reveal.png` })

  // Next turn: clean pad, someone else draws.
  await expect(tv.page.getByText('Turn 2 of 3')).toBeVisible()
  await expect.poll(() => inkOn(tv.page, 'pic-canvas')).toBe(0)

  expectNoErrors(tv, ...phones)
  await closeAll(tv, ...phones)
})

test('snakes: phones steer, reversing is harmless, and a crash ends the round', async ({ browser }) => {
  const tv = await openTv(browser)
  const ann = await joinPhone(browser, tv.joinUrl, 'Ann')
  const bob = await joinPhone(browser, tv.joinUrl, 'Bob')
  const GREEN: [number, number, number] = [0x66, 0xbb, 0x6a] // snake 1
  const BLUE: [number, number, number] = [0x42, 0xa5, 0xf5] // snake 2

  await ann.page.getByRole('radio', { name: 'Snakes' }).click()
  await ann.page.getByRole('button', { name: 'Start Snakes' }).click()
  await expect(tv.page.getByText('Round 1 of 3')).toBeVisible()
  await expect(tv.page.getByTestId('snakes-overlay')).toHaveText(/^([123]|Go)$/)
  await expect(ann.page.getByText('You are snake 1')).toBeVisible()
  await expect(bob.page.getByText('You are snake 2')).toBeVisible()
  await tv.page.screenshot({ path: `${shots}/snakes-countdown.png` })

  // Countdown over: the overlay goes and both snakes are on the board, each on its own row.
  await expect(tv.page.getByTestId('snakes-overlay')).toHaveCount(0)
  const annStart = (await colourBox(tv.page, 'snakes-canvas', GREEN))!
  const bobStart = (await colourBox(tv.page, 'snakes-canvas', BLUE))!
  expect(annStart.count).toBeGreaterThan(3000)
  expect(bobStart.count).toBeGreaterThan(3000)
  expect(annStart.maxY).toBeLessThan(bobStart.minY)

  // Up: the green snake climbs.
  await ann.page.getByRole('button', { name: 'Up' }).click()
  await expect.poll(async () => (await colourBox(tv.page, 'snakes-canvas', GREEN))?.minY).toBeLessThan(annStart.minY)

  // Right, then the opposite direction several times: ignored, the snake lives and keeps going right.
  await ann.page.getByRole('button', { name: 'Right' }).click()
  for (let i = 0; i < 3; i++) await ann.page.getByRole('button', { name: 'Left' }).click()
  const afterTurn = (await colourBox(tv.page, 'snakes-canvas', GREEN))!
  await expect.poll(async () => (await colourBox(tv.page, 'snakes-canvas', GREEN))?.maxX).toBeGreaterThan(afterTurn.maxX + 36)
  await expect(ann.page.getByTestId('snakes-status')).toHaveText(/^Length \d+, \d+ points$/)
  await tv.page.screenshot({ path: `${shots}/snakes-running.png` })
  await ann.page.screenshot({ path: `${shots}/snakes-phone.png` })

  // Up into the top wall: Ann is out, Bob is the last one alive and wins the round.
  await ann.page.getByRole('button', { name: 'Up' }).click()
  await expect(tv.page.getByTestId('snakes-overlay')).toHaveText('Bob wins the round')
  await expect(ann.page.getByTestId('snakes-status')).toHaveText('Round over')
  await expect(bob.page.getByTestId('snakes-status')).toHaveText('You won the round')
  await expect(ann.page.getByRole('button', { name: 'Up' })).toBeDisabled()
  await expect(tv.page.locator('.snk-chip-out')).toHaveCount(1)
  await expect(tv.page.locator('.snk-chip').nth(1).locator('.snk-chip-score')).toHaveText(/^[5-9]\d$/) // 50 bonus plus any food
  await tv.page.screenshot({ path: `${shots}/snakes-round-over.png` })

  // The next round starts by itself.
  await expect(tv.page.getByText('Round 2 of 3')).toBeVisible()
  await expect(ann.page.getByRole('button', { name: 'Up' })).toBeEnabled()

  await ann.page.getByRole('button', { name: 'End game' }).click()
  await ann.page.getByRole('button', { name: 'End for everyone' }).click()
  await expect(tv.page.getByText('Scan with your phone camera')).toBeVisible()

  expectNoErrors(tv, ann, bob)
  await closeAll(tv, ann, bob)
})

test('flap: birds fly side by side under their names, a tap jumps, and the round runs until the last one is down', async ({ browser }) => {
  const tv = await openTv(browser)
  const ann = await joinPhone(browser, tv.joinUrl, 'Ann')
  const bob = await joinPhone(browser, tv.joinUrl, 'Bob')
  const GREEN: [number, number, number] = [0x66, 0xbb, 0x6a] // bird 1
  const BLUE: [number, number, number] = [0x42, 0xa5, 0xf5] // bird 2

  await ann.page.getByRole('radio', { name: 'Flap' }).click()
  await ann.page.getByRole('button', { name: 'Start Flap' }).click()
  await expect(tv.page.getByText('Round 1 of 3')).toBeVisible()
  await expect(tv.page.getByTestId('flap-overlay')).toHaveText(/^([123]|Go)$/)
  await expect(ann.page.getByTestId('flap-status')).toHaveText(/^(Starts in [123]|Go)$/)
  await expect(ann.page.getByRole('button', { name: 'Flap' })).toBeDisabled()

  // During the countdown both birds wait next to each other, at the same height, each with its name above it.
  const annStart = (await colourBox(tv.page, 'flap-canvas', GREEN))!
  const bobStart = (await colourBox(tv.page, 'flap-canvas', BLUE))!
  // Only the plain parts of a body and the letters of a name are exactly the player's colour; shading and outlines are not.
  expect(annStart.count).toBeGreaterThan(800)
  expect(bobStart.count).toBeGreaterThan(800)
  expect(annStart.maxX).toBeLessThan(bobStart.minX)
  expect(Math.abs(annStart.maxY - bobStart.maxY)).toBeLessThan(30)
  await tv.page.screenshot({ path: `${shots}/flap-countdown.png` })

  // Go. Ann keeps tapping and stays up; Bob never taps, drops to the ground and is out. The round goes on for Ann.
  await expect(tv.page.getByTestId('flap-overlay')).toHaveCount(0)
  const flapButton = ann.page.getByRole('button', { name: 'Flap' })
  await expect(async () => {
    if (await flapButton.isEnabled()) await flapButton.click({ timeout: 1000 })
    await expect(bob.page.getByTestId('flap-status')).toHaveText(/^Crashed after \d+ m$/, { timeout: 100 })
  }).toPass({ intervals: [100], timeout: 10_000 })
  await expect(tv.page.locator('.flp-chip-out')).toHaveCount(1)
  await expect(tv.page.getByTestId('flap-overlay')).toHaveCount(0)
  await expect(ann.page.getByTestId('flap-status')).toHaveText('Fly as far as you can')
  await expect(bob.page.getByRole('button', { name: 'Flap' })).toBeDisabled()
  const annUp = (await colourBox(tv.page, 'flap-canvas', GREEN))!
  expect(annUp.maxY).toBeLessThan(annStart.maxY)
  await tv.page.screenshot({ path: `${shots}/flap-running.png` })
  await ann.page.screenshot({ path: `${shots}/flap-phone.png` })

  // Ann stops tapping. Only when she is down too is the round over; she flew furthest, and the distance is the score.
  await expect(tv.page.getByTestId('flap-overlay')).toHaveText('Ann flew furthest')
  await expect(ann.page.getByTestId('flap-status')).toHaveText(/^You flew \d+ m\. Total \d+ m$/)
  await expect(bob.page.getByTestId('flap-status')).toHaveText(/^You flew \d+ m\. Total \d+ m$/)
  await expect(tv.page.locator('.flp-chip-out')).toHaveCount(2)
  const metres = async (chip: number): Promise<number> => Number.parseInt((await tv.page.locator('.flp-chip').nth(chip).locator('.flp-chip-score').textContent()) ?? '', 10)
  expect(await metres(1)).toBeGreaterThan(5)
  expect(await metres(0)).toBeGreaterThan(await metres(1))
  await tv.page.screenshot({ path: `${shots}/flap-round-over.png` })

  // The next round starts by itself, with both birds back in the row.
  await expect(tv.page.getByText('Round 2 of 3')).toBeVisible()
  await expect(tv.page.locator('.flp-chip-out')).toHaveCount(0)

  await ann.page.getByRole('button', { name: 'End game' }).click()
  await ann.page.getByRole('button', { name: 'End for everyone' }).click()
  await expect(tv.page.getByText('Scan with your phone camera')).toBeVisible()

  expectNoErrors(tv, ann, bob)
  await closeAll(tv, ann, bob)
})

test('reaction: a false start, a tap after green, and the result', async ({ browser }) => {
  const tv = await openTv(browser)
  const ann = await joinPhone(browser, tv.joinUrl, 'Ann')
  const bob = await joinPhone(browser, tv.joinUrl, 'Bob')

  await ann.page.getByRole('radio', { name: 'Reaction' }).click()
  await ann.page.getByRole('button', { name: 'Start Reaction' }).click()
  const light = tv.page.getByTestId('reaction-light')
  await expect(light).toHaveText('Wait for green')
  await expect(bob.page.getByRole('status')).toHaveText('Tap when the TV turns green')

  // Ann jumps the gun: she is out for the round and the TV says so.
  await ann.page.getByRole('button', { name: 'Tap' }).click()
  await expect(ann.page.getByRole('status')).toHaveText('Too early. You sit this round out')
  await expect(ann.page.getByRole('button', { name: 'Tap' })).toBeDisabled()
  await expect(tv.page.locator('.rx-foot')).toHaveText('Too early: Ann')

  // Green comes two to five seconds after the round began. The phone gets no hint of it.
  await expect(light).toHaveText('TAP!')
  await expect(bob.page.getByRole('status')).toHaveText('Tap when the TV turns green')
  await tv.page.screenshot({ path: `${shots}/reaction-go.png` })
  await bob.page.screenshot({ path: `${shots}/reaction-phone.png` })

  await bob.page.getByRole('button', { name: 'Tap' }).click()
  await expect(bob.page.getByRole('status')).toHaveText(/^\d+ ms$/)
  await expect(tv.page.locator('.rx-row')).toHaveText([/^Bob\d+ ms\+3$/, /^Anntoo early$/])
  await expect(tv.page.locator('.rx-foot')).toHaveText(/^Next round in \d$/)
  await expect(bob.page.locator('.rxc-score')).toHaveText('3 points')
  await tv.page.screenshot({ path: `${shots}/reaction-result.png` })

  await expect(tv.page.getByText('Round 2 of 5')).toBeVisible()
  await expect(ann.page.getByRole('button', { name: 'Tap' })).toBeEnabled()

  expectNoErrors(tv, ann, bob)
  await closeAll(tv, ann, bob)
})
