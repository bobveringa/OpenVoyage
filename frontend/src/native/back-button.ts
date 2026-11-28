import { App } from '@capacitor/app'

import { isNativePlatform } from './platform'

/**
 * Android's back key goes back in the page's own history. The WebView's own
 * back skips entries added without a tap (Chromium's history intervention),
 * such as the one an overlay re-adds when back asks "Discard changes?"
 * first; a page's `history.back()` doesn't, so overlays close one at a time.
 * On the first entry it does nothing, as before.
 */
export function routeNativeBackButton() {
  if (!isNativePlatform()) return
  void App.addListener('backButton', () => window.history.back())
}
