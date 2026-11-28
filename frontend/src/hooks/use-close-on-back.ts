import { useCallback, useEffect, useId, useRef } from 'react'

const historyStateKey = 'openVoyageOverlayId'

/**
 * Makes the browser's (and Android's) back close an overlay instead of leaving
 * the page: while `open`, the overlay has its own history entry. `onBack`
 * runs when back pops it; returning `false` keeps the overlay open, e.g. to
 * ask about unsaved changes first. Closed any other way, the entry is dropped.
 *
 * Returns `closeThen(next)`: drop the entry, then run `next`, for a close that
 * navigates somewhere else straight after.
 */
export function useCloseOnBack(open: boolean, onBack: () => boolean | void) {
  const id = useId()
  const onBackRef = useRef(onBack)
  const nextRef = useRef<(() => void) | null>(null)
  const cleanupTimerRef = useRef<number | null>(null)
  onBackRef.current = onBack

  const ours = useCallback(() => window.history.state?.[historyStateKey] === id, [id])
  const push = useCallback(() => {
    window.history.pushState({ ...window.history.state, [historyStateKey]: id }, '')
  }, [id])

  useEffect(() => {
    if (!open) return undefined
    // A quick close and reopen (or StrictMode) keeps the same entry.
    if (cleanupTimerRef.current !== null) {
      window.clearTimeout(cleanupTimerRef.current)
      cleanupTimerRef.current = null
    }
    if (!ours()) push()

    const popState = () => {
      if (ours()) return
      const next = nextRef.current
      nextRef.current = null
      if (next) {
        onBackRef.current()
        next()
      } else if (onBackRef.current() === false) {
        push()
      }
    }
    window.addEventListener('popstate', popState)
    return () => {
      window.removeEventListener('popstate', popState)
      cleanupTimerRef.current = window.setTimeout(() => {
        cleanupTimerRef.current = null
        if (ours()) window.history.back()
      }, 0)
    }
  }, [open, ours, push])

  return useCallback((next: () => void) => {
    if (!ours()) {
      onBackRef.current()
      next()
      return
    }
    nextRef.current = next
    window.history.back()
  }, [ours])
}
