import { expect, test } from '@playwright/test'

const start = Date.parse('2026-09-20T12:00:00Z')
const points = Array.from({ length: 5 }, (_, i) => ({
  id: `point-${i}`,
  recorded_at: new Date(start + i * 60_000).toISOString(),
  latitude: 52.1 + i * 0.001,
  longitude: 5.1 + i * 0.001,
  // A walk, then a drive: two stretches in the Transport tool.
  travel_mode: i < 3 ? 'WALK' : 'CAR',
  travel_mode_source: 'AUTO',
  accuracy_meters: 5,
  altitude_meters: null,
  speed_mps: null,
  heading_degrees: null,
}))

for (const { mobile, insecure } of [
  { mobile: false, insecure: false },
  { mobile: true, insecure: false },
  { mobile: true, insecure: true },
]) {
  test.describe(`${mobile ? 'touch' : 'mouse'}${insecure ? ' over plain HTTP' : ''}`, () => {
  test.use({ hasTouch: mobile, isMobile: mobile })
  test(`session editor uses a scoped timeline and explicit save (${mobile ? 'mobile' : 'desktop'})`, async ({
    page, baseURL,
  }) => {
    const pageErrors: string[] = []
    page.on('pageerror', error => pageErrors.push(error.message))
    const insecureOrigin = 'http://tracking-editor.test'
    if (insecure) {
      // Serve the same fixture under a real non-loopback HTTP origin. Unlike
      // localhost, this naturally omits secure-context-only browser APIs.
      await page.route(`${insecureOrigin}/**`, async route => {
        const url = new URL(route.request().url())
        const response = await route.fetch({ url: `${baseURL}${url.pathname}${url.search}` })
        await route.fulfill({ response })
      })
    }
    await page.setViewportSize(
      mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    )
    const saves: unknown[] = []
    const actions: string[] = []
    await page.route('**/api/v1/**', async (route) => {
      const url = route.request().url()
      if (url.endsWith('/points')) {
        saves.push(route.request().postDataJSON())
        await route.fulfill({ status: 204 })
        return
      }
      if (url.endsWith('/stop')) {
        actions.push('stop')
        await route.fulfill({
          json: { id: 'session', ended_at: new Date().toISOString() },
        })
        return
      }
      if (url.includes('/samples')) {
        await route.fulfill({ json: { items: points, next_cursor: null } })
        return
      }
      if (url.endsWith('/sessions')) {
        await route.fulfill({
          json: {
            sessions: [
              {
                id: 'session',
                started_at: new Date(start).toISOString(),
                ended_at: null,
                recorded_by_user_id: 'other-user',
                sample_count: 5,
              },
            ],
          },
        })
        return
      }
      if (url.endsWith('/live-location-settings')) {
        await route.fulfill({ json: { share_live_location: false } })
        return
      }
      await route.fulfill({ json: {} })
    })
    await page.route('**/tile.openstreetmap.org/**', (route) =>
      route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#d5e5cf"/><path d="M0 80H256M80 0V256" stroke="#fff" stroke-width="12"/></svg>',
      }),
    )
    await page.goto(`${insecure ? insecureOrigin : ''}/tests/e2e/fixtures/tracking-editor.html`)
    if (insecure) {
      expect(await page.evaluate(() => window.isSecureContext)).toBe(false)
      expect(await page.evaluate(() => typeof crypto.randomUUID)).toBe('undefined')
    }
    await expect(
      page.getByRole('heading', { name: 'Recordings', exact: true }),
    ).toBeVisible()
    await expect(page.getByLabel('Recording paths map')).toHaveCount(0)
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
    await expect(
      page.getByRole('alertdialog', { name: 'Stop recording?' }),
    ).toBeVisible()
    expect(actions).toHaveLength(0)
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('button').filter({ hasText: '5 points' }).click()
    await expect(
      page.getByRole('dialog', { name: 'Recording details' }),
    ).toBeVisible()
    await expect(
      page.getByRole('dialog', { name: 'Recording details' }),
    ).toHaveCSS('position', 'fixed')
    await expect(page.getByLabel('Recording paths map')).toBeVisible()
    const editor = page.getByRole('dialog', { name: 'Recording details' })
    const panel = await editor.locator(':scope > div').boundingBox()
    if (!mobile) {
      expect(panel!.width).toBeLessThan(1280)
      expect(panel!.height).toBeLessThan(900)
    }
    await expect(page.getByRole('button', { name: 'Transport', exact: true })).toBeInViewport()
    await expect(page.getByRole('slider', { name: 'Editing range start' })).toBeInViewport()
    await page.screenshot({ path: test.info().outputPath('editor-default.png') })
    if (mobile) {
      const mapView = page.getByLabel('Recording paths map')
      const compactTransform = await page.locator('.leaflet-map-pane').getAttribute('style')
      const compactHeight = (await mapView.boundingBox())!.height
      await page.getByRole('button', { name: 'Expand map', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Compact map', exact: true })).toHaveAttribute('aria-expanded', 'true')
      expect((await mapView.boundingBox())!.height).toBeGreaterThan(compactHeight * 2)
      await expect(mapView).toHaveClass(/leaflet-container/)
      await expect(mapView.locator('.leaflet-tile-loaded').first()).toBeVisible()
      await expect(page.getByRole('button', { name: 'Save changes' })).toBeInViewport()
      await page.screenshot({ path: test.info().outputPath('editor-expanded.png') })
      await page.getByRole('button', { name: 'Compact map', exact: true }).click()
      expect((await mapView.boundingBox())!.height).toBe(compactHeight)
      await expect(mapView).toHaveClass(/leaflet-container/)
      await expect(mapView.locator('.leaflet-tile-loaded').first()).toBeVisible()
      await expect.poll(() => page.locator('.leaflet-map-pane').getAttribute('style')).toBe(compactTransform)
      await expect(page.getByRole('button', { name: 'Save changes' })).toBeDisabled()
    } else {
      await expect(page.getByRole('button', { name: 'Expand map', exact: true })).toBeHidden()
    }
    const mapPane = page.locator('.leaflet-map-pane')
    const mapTransformBeforeMove = await mapPane.getAttribute('style')
    const marker = page.locator('.leaflet-marker-icon').first()
    await marker.scrollIntoViewIfNeeded()
    const box = (await marker.boundingBox())!
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    if (mobile) {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 70, y: y - 50 }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await cdp.detach()
    } else {
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 1000, y, { steps: 15 })
      await page.mouse.up()
      await expect(page.getByRole('status')).toHaveText('500 m move limit reached.')
    }
    await expect.poll(() => mapPane.getAttribute('style')).toBe(mapTransformBeforeMove)
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    const map = page.getByLabel('Recording paths map')
    await map.scrollIntoViewIfNeeded()
    const mapBeforeInsert = (await map.boundingBox())!
    const markerBeforeInsert = (await marker.boundingBox())!
    const markerOffsetX =
      markerBeforeInsert.x + markerBeforeInsert.width / 2 - mapBeforeInsert.x
    const markerOffsetY =
      markerBeforeInsert.y + markerBeforeInsert.height / 2 - mapBeforeInsert.y
    await page.getByRole('button', { name: 'Insert after point' }).click()
    await map.scrollIntoViewIfNeeded()
    const mapBox = (await map.boundingBox())!
    const insertX = mapBox.x + markerOffsetX
    const insertY = mapBox.y + markerOffsetY
    if (mobile) await page.touchscreen.tap(insertX, insertY)
    else await page.mouse.click(insertX, insertY)
    expect(pageErrors, 'insertion must not throw in the browser').toEqual([])
    await expect(page.getByRole('region', { name: 'Recording timeline' })).toContainText('6 of 6 points')
    const insertedMarker = page.locator('.leaflet-marker-icon').first()
    const insertedMarkerBox = (await insertedMarker.boundingBox())!
    if (mobile) {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [
          {
            x: insertedMarkerBox.x + insertedMarkerBox.width / 2,
            y: insertedMarkerBox.y + insertedMarkerBox.height / 2,
          },
        ],
      })
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          {
            x: insertedMarkerBox.x + insertedMarkerBox.width / 2 + 20,
            y: insertedMarkerBox.y + insertedMarkerBox.height / 2,
          },
        ],
      })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await cdp.detach()
    } else {
      await page.mouse.move(
        insertedMarkerBox.x + insertedMarkerBox.width / 2,
        insertedMarkerBox.y + insertedMarkerBox.height / 2,
      )
      await page.mouse.down()
      await page.mouse.move(
        insertedMarkerBox.x + insertedMarkerBox.width / 2 + 20,
        insertedMarkerBox.y + insertedMarkerBox.height / 2,
      )
      await page.mouse.up()
    }
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    if (insecure) {
      // Reinsert after undo, then verify the temporary ID never reaches the
      // API: the server must still recognize this as a new point.
      await page.getByRole('button', { name: 'Insert after point' }).click()
      await map.scrollIntoViewIfNeeded()
      const currentMapBox = (await map.boundingBox())!
      await page.touchscreen.tap(currentMapBox.x + markerOffsetX, currentMapBox.y + markerOffsetY)
      await expect(page.getByRole('region', { name: 'Recording timeline' })).toContainText('6 of 6 points')
      await page.getByRole('button', { name: 'Save changes' }).click()
      await expect(editor).toHaveCount(0)
      expect(saves).toHaveLength(1)
      // Points carry no mode: modes are changed in the Transport tool.
      const savedPoints = points.map(({ id, latitude, longitude }) => ({ id, latitude, longitude }))
      expect(saves.pop()).toEqual({ points: [
        savedPoints[0],
        { latitude: expect.any(Number), longitude: expect.any(Number) },
        ...savedPoints.slice(1),
      ] })
      await page.getByRole('button').filter({ hasText: '5 points' }).click()
    }
    const lower = page.getByRole('slider', { name: 'Editing range start' })
    const upper = page.getByRole('slider', { name: 'Editing range end' })
    const initialMapTransform = await mapPane.getAttribute('style')
    await lower.fill(String(start + 60_000))
    await upper.fill(String(start + 180_000))
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await lower.fill(String(start + 90_000))
    await expect(page.getByLabel('Point number')).toHaveValue('1')
    await lower.fill(String(start + 60_000))
    await expect(page.getByLabel('Point number')).toHaveValue('2')
    await page.getByRole('button', { name: 'Previous', exact: true }).click()
    await expect.poll(() => mapPane.getAttribute('style')).toBe(initialMapTransform)
    await expect(
      page.getByText('3 of 5 points in view.', { exact: false }),
    ).toBeVisible()
    await page.getByRole('heading', { name: 'Timeline' }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: test.info().outputPath('session-editor.png') })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true)
    await page.getByRole('button', { name: 'Delete point', exact: true }).click()
    await page.getByRole('button', { name: 'Save changes' }).click()
    expect(saves).toHaveLength(1)
    expect(JSON.stringify(saves.pop())).not.toContain('travel_mode')
    await page.getByRole('button').filter({ hasText: '5 points' }).click()
    await page
      .getByRole('button', { name: 'Delete point', exact: true })
      .click()
    await page.getByRole('button', { name: '← Recordings' }).click()
    await expect(
      page.getByRole('alertdialog', { name: 'Discard point changes?' }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: 'Discard changes', exact: true })
      .click()
    expect(saves).toHaveLength(0)
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
    await page
      .getByRole('button', { name: 'Stop recording', exact: true })
      .click()
    await expect.poll(() => actions.length).toBe(1)
    await page
      .getByRole('button', { name: 'Delete recording', exact: true })
      .click()
    await expect(
      page.getByRole('alertdialog', { name: 'Delete recording?' }),
    ).toBeVisible()
    await expect(
      page
        .getByRole('button', { name: 'Delete recording', exact: true })
        .last(),
    ).toHaveClass(/bg-destructive/)
    expect(pageErrors).toEqual([])
  })
  })
}


type ModeRequest = { from_sample_id?: string; after_sample_id?: string; to_sample_id: string; travel_mode: string | null }

async function openEditor(page: import('@playwright/test').Page, options: { source?: string; stretch?: boolean } = {}) {
  const requests: ModeRequest[] = []
  const state = points.map((point) => ({ ...point }))
  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url()
    if (url.endsWith('/travel-mode')) {
      const body = route.request().postDataJSON() as ModeRequest
      requests.push(body)
      const from = state.findIndex((point) => point.id === (body.from_sample_id ?? body.after_sample_id)) + (body.from_sample_id ? 0 : 1)
      const to = state.findIndex((point) => point.id === body.to_sample_id)
      const changed = state.slice(from, to + 1).map((point) => {
        point.travel_mode = body.travel_mode ?? (Number(point.id.slice(-1)) < 3 ? 'WALK' : 'CAR')
        point.travel_mode_source = body.travel_mode === null ? 'AUTO' : 'USER'
        return { id: point.id, travel_mode: point.travel_mode, travel_mode_source: point.travel_mode_source }
      })
      await route.fulfill({ json: { changed } })
      return
    }
    if (url.includes('/samples')) {
      await route.fulfill({ json: { items: state, next_cursor: null } })
      return
    }
    if (url.endsWith('/sessions')) {
      await route.fulfill({ json: { sessions: [{
        id: 'session', started_at: new Date(start).toISOString(), ended_at: new Date(start + 600_000).toISOString(),
        recorded_by_user_id: 'owner', sample_count: 5, source: options.source ?? 'MOBILE_GPS',
      }] } })
      return
    }
    if (url.endsWith('/live-location-settings')) {
      await route.fulfill({ json: { share_live_location: false } })
      return
    }
    await route.fulfill({ json: {} })
  })
  await page.route('**/tile.openstreetmap.org/**', (route) => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#d5e5cf"/></svg>',
  }))
  await page.goto(`/tests/e2e/fixtures/tracking-editor.html${options.stretch ? '?stretch' : ''}`)
  if (!options.stretch) await page.getByRole('button').filter({ hasText: '5 points' }).click()
  await expect(page.getByRole('dialog', { name: 'Recording details' })).toBeVisible()
  return requests
}

test('Transport tool changes stretches, splits from a point and resets to automatic', async ({ page }) => {
  const requests = await openEditor(page)
  await page.getByRole('button', { name: 'Transport', exact: true }).click()
  const stretches = page.getByRole('list', { name: 'Transport stretches' }).getByRole('button')
  await expect(stretches).toHaveCount(2)
  await expect(stretches.nth(0)).toContainText('Walk')
  await expect(stretches.nth(1)).toContainText('Car')

  // Change one stretch.
  await stretches.nth(1).click()
  await page.getByRole('group', { name: 'Transport mode' }).getByRole('button', { name: 'Train', exact: true }).click()
  await expect.poll(() => requests.length).toBe(1)
  expect(requests[0]).toEqual({ from_sample_id: 'point-3', to_sample_id: 'point-4', travel_mode: 'TRAIN' })
  await expect(stretches.nth(1)).toContainText('Train')
  await expect(stretches.nth(1)).toContainText('set by you')
  // Mode edits are saved straight away, outside the point draft.
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled()
  await page.screenshot({ path: test.info().outputPath('transport-tool.png') })

  // Split from a point: the request starts at the sample after the selected one.
  await page.getByRole('button', { name: 'Edit point', exact: true }).click()
  await page.getByLabel('Point number').fill('2')
  await page.getByRole('button', { name: 'Transport', exact: true }).click()
  await page.getByRole('button', { name: 'Split from point' }).click()
  await page.getByRole('group', { name: 'Transport mode' }).getByRole('button', { name: 'Bike', exact: true }).click()
  await expect.poll(() => requests.length).toBe(2)
  expect(requests[1]).toEqual({ from_sample_id: 'point-2', to_sample_id: 'point-2', travel_mode: 'BIKE' })
  await expect(stretches).toHaveCount(3)

  // The last sample of a stretch has nothing after it in that stretch.
  await page.getByRole('button', { name: 'Edit point', exact: true }).click()
  await page.getByLabel('Point number').fill('5')
  await page.getByRole('button', { name: 'Transport', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Split from point' })).toBeDisabled()

  // Several stretches at once: shift-click, or extend to the next one.
  await stretches.nth(0).click()
  await stretches.nth(1).click({ modifiers: ['Shift'] })
  await page.getByRole('button', { name: 'Extend to next' }).click()
  await expect(page.getByText('Mode for 3 stretches')).toBeVisible()
  await page.getByRole('group', { name: 'Transport mode' }).getByRole('button', { name: 'Ferry', exact: true }).click()
  await expect.poll(() => requests.length).toBe(3)
  expect(requests[2]).toEqual({ from_sample_id: 'point-0', to_sample_id: 'point-4', travel_mode: 'FERRY' })
  await expect(stretches).toHaveCount(1)

  // Back to automatic.
  await stretches.nth(0).click()
  await page.getByRole('group', { name: 'Transport mode' }).getByRole('button', { name: 'Automatic', exact: true }).click()
  await expect.poll(() => requests.length).toBe(4)
  expect(requests[3]).toEqual({ from_sample_id: 'point-0', to_sample_id: 'point-4', travel_mode: null })
  await expect(stretches.nth(0)).toContainText('Walk')
  await expect(stretches.nth(0)).not.toContainText('set by you')
})

test('Transport tool waits for unsaved point changes', async ({ page }) => {
  const requests = await openEditor(page)
  await page.getByRole('button', { name: 'Delete point', exact: true }).click()
  await page.getByRole('button', { name: 'Transport', exact: true }).click()
  await expect(page.getByText('Save or undo point changes first.')).toBeVisible()
  await page.getByRole('list', { name: 'Transport stretches' }).getByRole('button').first().click()
  await expect(page.getByRole('group', { name: 'Transport mode' }).getByRole('button', { name: 'Train', exact: true })).toBeDisabled()
  expect(requests).toHaveLength(0)
})

test('back leaves the editor for the list, asking first about unsaved points', async ({ page }) => {
  // Android's back is the browser's.
  await openEditor(page)
  const editor = page.getByRole('dialog', { name: 'Recording details' })
  const discard = page.getByRole('alertdialog', { name: 'Discard point changes?' })
  await page.getByRole('button', { name: 'Delete point', exact: true }).click()
  await page.evaluate(() => history.back())
  await expect(discard).toBeVisible()
  await expect(editor).toBeVisible()
  // Back on the question keeps editing, the change still there.
  await page.evaluate(() => history.back())
  await expect(discard).toHaveCount(0)
  await expect(editor).toContainText('Unsaved changes')
  await page.evaluate(() => history.back())
  await discard.getByRole('button', { name: 'Discard changes', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(page.getByRole('button').filter({ hasText: '5 points' })).toBeVisible()

  // Without changes, back goes straight to the list.
  await page.getByRole('button').filter({ hasText: '5 points' }).click()
  await expect(editor).toBeVisible()
  await page.evaluate(() => history.back())
  await expect(editor).toHaveCount(0)
  await expect(page.getByRole('button').filter({ hasText: '5 points' })).toBeVisible()
})

test('a finished flight recording has no Transport tool', async ({ page }) => {
  await openEditor(page, { source: 'FLIGHT_TRACK' })
  await expect(page.getByRole('button', { name: 'Edit point', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Transport', exact: true })).toHaveCount(0)
})


test('a stretch opened from the map starts selected in the Transport tool', async ({ page }) => {
  await openEditor(page, { stretch: true })
  const stretches = page.getByRole('list', { name: 'Transport stretches' }).getByRole('button')
  // After point-2 up to point-4 is the drive.
  await expect(stretches.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await expect(stretches.nth(0)).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByText('Mode for this stretch')).toBeVisible()
})

test('selecting a stretch zooms the map to it', async ({ page }) => {
  // Keep a handle to each Leaflet map as it is created (test browser only).
  await page.addInitScript(() => {
    let leaflet: unknown
    Object.defineProperty(window, 'L', {
      configurable: true,
      get: () => leaflet,
      set: (value: { Map: { addInitHook: (hook: () => void) => void } }) => {
        leaflet = value
        value.Map.addInitHook(function (this: unknown) {
          ((window as unknown as { __maps?: unknown[] }).__maps ??= []).push(this)
        })
      },
    })
  })
  await openEditor(page)
  await page.getByRole('button', { name: 'Transport', exact: true }).click()
  type View = { lat: number; lng: number; zoom: number }
  const view = () => page.evaluate(() => {
    type LeafletMap = { getCenter(): { lat: number; lng: number }; getZoom(): number; getContainer(): HTMLElement }
    const map = (window as unknown as { __maps: LeafletMap[] }).__maps.filter((item) => item.getContainer().isConnected).pop()!
    return { ...map.getCenter(), zoom: map.getZoom() }
  })
  const before: View = await view()
  // The walk is the first three points; the map moves to centre on it.
  await page.getByRole('list', { name: 'Transport stretches' }).getByRole('button').first().click()
  await expect.poll(async () => {
    const after = await view()
    return Math.abs(after.lat - before.lat) + Math.abs(after.lng - before.lng) + Math.abs(after.zoom - before.zoom)
  }).toBeGreaterThan(0.0001)
})
