import { createRoot } from 'react-dom/client'
import { PublicSettingsContext } from '../../../src/settings/public-settings-context'
import { ThemeProvider } from '../../../src/theme/theme-provider'
import { TripLeafletMap } from '../../../src/pages/trip-detail/trip-map'
import type { TravelPost, TravelPostRouteSegment } from '../../../src/pages/trip-detail/models'
import { formatPostTime } from '../../../src/lib/date-time'
import '../../../src/index.css'

const timestamp = '2026-10-19T12:00:00Z'
const segment = (travelMode: TravelPostRouteSegment['travelMode'], coordinates: [number, number][],
  visibleToMembersOnly = false): TravelPostRouteSegment => ({ travelMode, coordinates, visibleToMembersOnly, source: 'MOBILE_GPS' })

// A walk to the car, a drive split by a post, a stop and a members-only ride.
const opening = [
  segment('WALK', [[51.30, 5.00], [51.41, 5.33]]),
  segment('CAR', [[51.41, 5.33], [51.45, 5.50], [51.47, 5.60]]),
]
const post: TravelPost = {
  id: 'post', title: 'Lunch stop', coordinates: [51.47, 5.60], bubbleMediaId: null, excerpt: '', isDraft: false,
  location: 'Lunch', locationName: 'Lunch', media: [], occurredAt: timestamp, publishedAt: timestamp, revision: 1,
  routeAfter: { durationSeconds: 3600, segments: [
    segment('CAR', [[51.47, 5.60], [51.55, 5.90], [51.60, 6.30]]),
    segment('UNKNOWN', [[51.60, 6.30], [51.62, 6.32]]),
    segment('BIKE', [[51.62, 6.32], [51.66, 6.45], [51.72, 6.65]], true),
  ] },
  time: formatPostTime(timestamp, 'Europe/Amsterdam'),
  author: { id: 'owner', displayName: 'Owner', initials: 'O', profilePicture: null },
  social: { canInteract: false, canLike: false, commentCount: 0, likeCount: 0, viewerHasLiked: false },
}

export function Preview() {
  return <main style={{ position: 'relative', height: '100dvh' }}>
    <TripLeafletMap draftMapLocation={null} mapPointEnabled={false} onDraftMapPointSelect={() => {}}
      resetNonce={0} routeMode="travel-timeline" stops={[]} connections={[]} travelPosts={[post]}
      trackingGeometry={{ openingRoute: { durationSeconds: null, segments: opening } }} />
  </main>
}

createRoot(document.getElementById('root')!).render(<PublicSettingsContext value={{ settings: {}, refresh: async () => true }}>
  <ThemeProvider><Preview /></ThemeProvider>
</PublicSettingsContext>)
