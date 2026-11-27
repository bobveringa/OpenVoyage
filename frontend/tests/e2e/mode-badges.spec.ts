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
