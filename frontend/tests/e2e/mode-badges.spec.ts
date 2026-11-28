import { expect, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.route('**/tile.openstreetmap.org/**', (route) => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#acd4df"/></svg>',
  }))
})

test('travel map shows one badge per mode run, skipping unknown stretches', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/mode-badges.html')
  const badges = page.locator('.trip-map-mode-badge')
  await expect(badges.first()).toBeVisible()
  // The drive is split by the post but is one run, so one CAR badge.
  await expect.poll(async () => badges.evaluateAll((items) =>
    items.map((item) => item.getAttribute('data-travel-mode')).sort())).toEqual(['BIKE', 'CAR', 'WALK'])
  await expect(page.locator('.trip-map-mode-badge[data-travel-mode="BIKE"]')).toHaveAttribute('data-members-only', 'true')
  await expect(page.locator('.trip-map-mode-badge[data-travel-mode="CAR"]')).toHaveAttribute('aria-label', 'Car')
  await expect(page.locator('.trip-map-mode-badge[data-travel-mode="CAR"]')).toHaveAttribute('data-editable', 'false')
})

test('badges are re-placed after zooming out, never overlapping', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/mode-badges.html')
  await expect(page.locator('.trip-map-mode-badge').first()).toBeVisible()
  for (let step = 0; step < 4; step += 1) {
    await page.locator('.leaflet-control-zoom-out').click()
    await page.waitForTimeout(400)
    const centers = await page.locator('.trip-map-mode-badge').evaluateAll((items) => items.map((item) => {
      const box = item.getBoundingClientRect()
      return [box.left + box.width / 2, box.top + box.height / 2]
    }))
    for (const [index, [x, y]] of centers.entries()) {
      for (const [otherX, otherY] of centers.slice(index + 1)) expect(Math.hypot(x - otherX, y - otherY)).toBeGreaterThanOrEqual(47)
    }
  }
})

test('a member corrects a stretch from its badge', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/mode-badges.html?editable')
  const car = page.locator('.trip-map-mode-badge[data-travel-mode="CAR"]')
  await expect(car).toHaveAttribute('data-editable', 'true')
  await expect(car).toHaveAttribute('role', 'button')
  await expect(car).toHaveAttribute('aria-label', 'Car. Change transport')
  await car.click()
  const dialog = page.getByRole('dialog', { name: 'Change transport' })
  await expect(dialog).toBeVisible()
  // The stretch being changed is highlighted on the map, and named.
  await expect(page.locator('path.trip-map-mode-highlight')).not.toHaveCount(0)
  await expect(dialog).toContainText('Car')
  await expect(dialog).toContainText('km highlighted')
  await page.screenshot({ path: test.info().outputPath('map-correction.png') })
  await dialog.getByRole('button', { name: 'Train', exact: true }).click()
  // The run spans the post, so the range runs from the first segment's start
  // to the last segment's end.
  await expect(page.getByTestId('requests')).toHaveText(JSON.stringify([
    { sessionId: 'session-1', afterSampleId: 's3', toSampleId: 's12', travelMode: 'TRAIN' },
  ]))
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.trip-map-mode-badge[data-travel-mode="TRAIN"]')).toBeVisible()
  await expect(page.locator('.trip-map-mode-badge[data-travel-mode="CAR"]')).toHaveCount(0)

  await expect(page.locator('path.trip-map-mode-highlight')).toHaveCount(0)

  await page.locator('.trip-map-mode-badge[data-travel-mode="TRAIN"]').click()
  await dialog.getByRole('button', { name: 'Open this stretch in the editor' }).click()
  await expect(page.getByTestId('opened')).toHaveText(JSON.stringify({ sessionId: 'session-1', afterSampleId: 's3', toSampleId: 's12' }))
  await expect(page.locator('path.trip-map-mode-highlight')).toHaveCount(0)
})

test('back closes the picker and stays on the page', async ({ page }) => {
  // Android's back is the browser's: it must not leave the trip.
  await page.goto('/tests/e2e/fixtures/mode-badges.html?editable')
  const url = page.url()
  const dialog = page.getByRole('dialog', { name: 'Change transport' })
  await page.locator('.trip-map-mode-badge[data-travel-mode="CAR"]').click()
  await expect(dialog).toBeVisible()
  await page.evaluate(() => history.back())
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('path.trip-map-mode-highlight')).toHaveCount(0)
  expect(page.url()).toBe(url)

  // Closed another way, the picker leaves no entry for back to step through.
  await page.locator('.trip-map-mode-badge[data-travel-mode="CAR"]').click()
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => history.state?.openVoyageOverlayId ?? null)).toBeNull()

  // Opening the editor drops the picker's entry first.
  await page.locator('.trip-map-mode-badge[data-travel-mode="CAR"]').click()
  await dialog.getByRole('button', { name: 'Open this stretch in the editor' }).click()
  await expect(page.getByTestId('opened')).not.toBeEmpty()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => history.state?.openVoyageOverlayId ?? null)).toBeNull()
})

test('a refused correction keeps the old icon and says why', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/mode-badges.html?editable&fail')
  await page.locator('.trip-map-mode-badge[data-travel-mode="WALK"]').click()
  const dialog = page.getByRole('dialog', { name: 'Change transport' })
  await dialog.getByRole('button', { name: 'Bike', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('The server refused the change.')
  await expect(page.locator('.trip-map-mode-badge[data-travel-mode="WALK"]')).toBeVisible()
})

for (const [name, query] of [['a viewer or share-link reader', '?editable&no-ranges'], ['a map without editing', '']]) {
  test(`badges are display-only for ${name}`, async ({ page }) => {
    await page.goto(`/tests/e2e/fixtures/mode-badges.html${query}`)
    const car = page.locator('.trip-map-mode-badge[data-travel-mode="CAR"]')
    await expect(car).toHaveAttribute('data-editable', 'false')
    await expect(car).toHaveAttribute('role', 'img')
    await expect(page.locator('.trip-map-mode-badge-icon.leaflet-interactive')).toHaveCount(0)
    await car.click({ force: true })
    await expect(page.getByRole('dialog', { name: 'Change transport' })).toHaveCount(0)
  })
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the picker is a sheet with labelled touch-size tiles, the stretch kept in view above it', async ({ page }) => {
    await page.goto('/tests/e2e/fixtures/mode-badges.html?editable&mobile')
    const car = page.locator('.trip-map-mode-badge[data-travel-mode="CAR"]')
    const map = (await page.locator('.leaflet-container').boundingBox())!
    for (let step = 0; step < 4 && !(await car.count()); step += 1) {
      await page.mouse.dblclick(map.x + map.width / 2, map.y + map.height / 2)
      await page.waitForTimeout(700)
    }
    const badge = (await car.boundingBox())!
    await page.mouse.click(badge.x + badge.width / 2, badge.y + badge.height / 2)
    const sheet = page.getByRole('dialog', { name: 'Change transport' })
    await expect(sheet).toHaveAttribute('data-layout', 'sheet')
    const train = sheet.getByRole('button', { name: 'Train', exact: true })
    await expect(train).toHaveText('Train')
    const tile = (await train.boundingBox())!
    expect(tile.height).toBeGreaterThanOrEqual(44)
    // The whole highlighted stretch ends up above the sheet.
    await page.waitForTimeout(1200)
    const top = (await sheet.boundingBox())!.y
    const highlight = await page.locator('path.trip-map-mode-highlight').first().boundingBox()
    expect(highlight!.y + highlight!.height).toBeLessThanOrEqual(top)
    await page.screenshot({ path: test.info().outputPath('phone-sheet.png') })
    await train.click()
    await expect(page.getByTestId('requests')).toContainText('"travelMode":"TRAIN"')
    await expect(sheet).toHaveCount(0)
  })
})
