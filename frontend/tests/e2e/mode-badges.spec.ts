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
