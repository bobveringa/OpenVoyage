import { beforeEach, expect, it, vi } from 'vitest'

import { routeNativeBackButton } from './back-button'

const native = vi.hoisted(() => ({ isNative: false, addListener: vi.fn() }))
vi.mock('./platform', () => ({ isNativePlatform: () => native.isNative }))
vi.mock('@capacitor/app', () => ({ App: { addListener: native.addListener } }))

beforeEach(() => {
  native.addListener.mockReset()
})

it('sends Android back to the page history', () => {
  native.isNative = true
  const back = vi.spyOn(window.history, 'back').mockImplementation(() => {})
  routeNativeBackButton()
  expect(native.addListener).toHaveBeenCalledWith('backButton', expect.any(Function))
  native.addListener.mock.calls[0]![1]()
  expect(back).toHaveBeenCalledOnce()
})

it('leaves the browser back alone on the web', () => {
  native.isNative = false
  routeNativeBackButton()
  expect(native.addListener).not.toHaveBeenCalled()
})
