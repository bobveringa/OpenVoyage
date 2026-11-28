import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PublicSettingsContext } from '../../../src/settings/public-settings-context'
import { ThemeProvider } from '../../../src/theme/theme-provider'
import { TripLeafletMap } from '../../../src/pages/trip-detail/trip-map'
import { TravelModeEditContext } from '../../../src/pages/trip-detail/travel-mode-edit-context'
import type { TravelMode, TravelPost, TravelPostRouteSegment } from '../../../src/pages/trip-detail/models'
import { formatPostTime } from '../../../src/lib/date-time'
import '../../../src/index.css'

const params = new URLSearchParams(location.search)
// ?editable: a member who manages tracking. ?no-ranges: the server sent no
// edit ranges (a viewer or share-link reader). ?fail: the change is refused.
const editable = params.has('editable')
const withRanges = !params.has('no-ranges')

const timestamp = '2026-10-19T12:00:00Z'
const range = (after: string, to: string) => (withRanges ? { sessionId: 'session-1', afterSampleId: after, toSampleId: to } : null)
const segment = (travelMode: TravelMode, coordinates: [number, number][], edit: TravelPostRouteSegment['edit'],
  visibleToMembersOnly = false): TravelPostRouteSegment => ({ travelMode, coordinates, visibleToMembersOnly, source: 'MOBILE_GPS', edit })

function routes(modes: { walk: TravelMode; car: TravelMode; bike: TravelMode }) {
  // A walk to the car, a drive split by a post, a stop and a members-only ride.
  const opening = [
    segment(modes.walk, [[51.30, 5.00], [51.41, 5.33]], range('s0', 's3')),
    segment(modes.car, [[51.41, 5.33], [51.45, 5.50], [51.47, 5.60]], range('s3', 's8')),
  ]
  const after = [
    segment(modes.car, [[51.47, 5.60], [51.55, 5.90], [51.60, 6.30]], range('s6', 's12')),
    segment('UNKNOWN', [[51.60, 6.30], [51.62, 6.32]], range('s12', 's13')),
    segment(modes.bike, [[51.62, 6.32], [51.66, 6.45], [51.72, 6.65]], range('s13', 's20'), true),
  ]
  return { opening, after }
}

const post = (after: TravelPostRouteSegment[]): TravelPost => ({
  id: 'post', title: 'Lunch stop', coordinates: [51.47, 5.60], bubbleMediaId: null, excerpt: '', isDraft: false,
  location: 'Lunch', locationName: 'Lunch', media: [], occurredAt: timestamp, publishedAt: timestamp, revision: 1,
  routeAfter: { durationSeconds: 3600, segments: after },
  time: formatPostTime(timestamp, 'Europe/Amsterdam'),
  author: { id: 'owner', displayName: 'Owner', initials: 'O', profilePicture: null },
  social: { canInteract: false, canLike: false, commentCount: 0, likeCount: 0, viewerHasLiked: false },
})

export function Preview() {
  const [modes, setModes] = useState({ walk: 'WALK' as TravelMode, car: 'CAR' as TravelMode, bike: 'BIKE' as TravelMode })
  const [requests, setRequests] = useState<unknown[]>([])
  const [opened, setOpened] = useState('')
  const { opening, after } = routes(modes)
  const map = <TripLeafletMap fitMode={params.has('mobile') ? 'mobile-travel' : 'workspace'} draftMapLocation={null} mapPointEnabled={false} onDraftMapPointSelect={() => {}}
    resetNonce={0} routeMode="travel-timeline" stops={[]} connections={[]} travelPosts={[post(after)]}
    trackingGeometry={{ openingRoute: { durationSeconds: null, segments: opening } }} />
  return <main style={{ position: 'relative', height: '100dvh' }}>
    <output data-testid="requests" style={{ position: 'absolute', zIndex: 1000, bottom: 0 }}>{JSON.stringify(requests)}</output>
    <output data-testid="opened" style={{ position: 'absolute', zIndex: 1000, bottom: 20 }}>{opened}</output>
    {editable ? (
      <TravelModeEditContext value={{
        changeTravelMode: async (edit, travelMode) => {
          setRequests((current) => [...current, { ...edit, travelMode }])
          if (params.has('fail')) throw new Error('The server refused the change.')
          // What a refetched timeline would show.
          if (edit.afterSampleId === 's3') setModes((current) => ({ ...current, car: travelMode ?? 'CAR' }))
        },
        openRecording: (edit) => setOpened(JSON.stringify(edit)),
      }}>{map}</TravelModeEditContext>
    ) : map}
  </main>
}

createRoot(document.getElementById('root')!).render(<PublicSettingsContext value={{ settings: {}, refresh: async () => true }}>
  <ThemeProvider><Preview /></ThemeProvider>
</PublicSettingsContext>)
