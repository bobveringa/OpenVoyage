import type * as L from 'leaflet'

import type { ItineraryConnection, Media, RouteOverview, Stay } from '@/api/client'
import type { PostTimeLabels } from '@/lib/date-time'

export type TripVisibility = 'PLATFORM_PUBLIC' | 'PRIVATE' | 'PUBLIC'
export type TripRole = 'MEMBER' | 'OWNER'
export type TravelMode =
  | 'BIKE'
  | 'BUS'
  | 'CAR'
  | 'FERRY'
  | 'FLIGHT'
  | 'MOTORCYCLE'
  | 'OTHER'
  | 'TRAIN'
  | 'UNKNOWN'
  | 'WALK'

export type TripViewModel = {
  description: string
  endDate: string
  id: string
  name: string
  startDate: string
  visibility: TripVisibility
}

export type TripMemberViewModel = {
  email: string
  id: string
  name: string
  profilePicture: Media | null
  role: TripRole
  userId?: string
  username: string | null
}

export type TripViewerViewModel = {
  email: string
  id: string
  name: string
  userId?: string
}

export type ShareLinkViewModel = {
  displayName: string | null
  displayNameLocked: boolean
  expiresAt: string | null
  id: string
  label: string
  lastUsedAt: string | null
  interactionsEnabled: boolean
  revokedAt: string | null
  token?: string | null
  tripId?: string
}

export type UserSummaryViewModel = {
  first_name: string | null
  id: string
  last_name: string | null
  username: string | null
}

export type ItineraryLocation = {
  country_code: string
  full_name: string
  id: string
  latitude: number
  longitude: number
  name: string
  region: string
  timezone: string
}

export type Stop = {
  created_at: string
  /** Null when the creator's account has been deleted. */
  created_by: UserSummaryViewModel | null
  id: string
  /** Where the marker is shown. */
  location: ItineraryLocation
  /** The place the stop was made for. Same id as location until the marker moves. */
  original_location: ItineraryLocation
  notes: string
  notes_updated_at: string | null
  planned_nights: number
  planned_start_date: string
  /** Trip members only. Sorted by check-in date, then name. */
  stays: Stay[]
  title: string
  trip_id: string
  updated_at: string
  visited: boolean
}

export type Connection = ItineraryConnection

// Map rendering accepts only the fields available to trip viewers. Planning
// models are structurally compatible and may supply editor-only decorations.
export type MapStop = Pick<Stop, 'id' | 'title' | 'location'> & { notes?: string }
export type MapConnection = Omit<RouteOverview['connections'][number], 'segments'> & {
  segments: (RouteOverview['connections'][number]['segments'][number] & {
    route_options?: { geometry: ItineraryConnection['route']['geometry'] }[]
  })[]
}

export type PostMedia = {
  alt: string
  file?: File
  media_id?: string
  poster?: string
  src: string
  thumbnail?: string
  type?: 'image' | 'video'
}

export type TravelPost = {
  author: {
    displayName: string
    /** Null when the author's account has been deleted. */
    id: string | null
    initials: string
    profilePicture: Media | null
  }
  coordinates: L.LatLngTuple
  bubbleMediaId: string | null
  excerpt: string
  id: string
  isDraft: boolean
  /** Full place label for display, e.g. `Kyoto, Kyoto, Japan`. */
  location: string
  /** Short place name, e.g. `Kyoto` ("local time in Kyoto"). */
  locationName: string
  media: readonly PostMedia[]
  occurredAt: string
  publishedAt: string | null
  revision: number
  routeAfter: TravelPostRoute | null
  time: PostTimeLabels
  title: string
  social: {
    canInteract: boolean
    canLike: boolean
    commentCount: number
    likeCount: number
    viewerHasLiked: boolean
  }
}

export type TravelPostRoute = {
  durationSeconds: number | null
  segments: readonly TravelPostRouteSegment[]
}

export type TravelPostRouteSegment = {
  coordinates: L.LatLngTuple[]
  travelMode: TravelMode
  visibleToMembersOnly?: boolean
  source?: 'MOBILE_GPS' | 'FLIGHT_ESTIMATE' | 'FLIGHT_TRACK' | 'POST_CONNECTOR'
  /** The GPS fixes behind this segment; only sent to members who manage tracking. */
  edit?: { sessionId: string; afterSampleId: string; toSampleId: string } | null
}

/** GPS-derived map data that does not belong to any single post. */
export type TripTrackingGeometry = {
  openingRoute: TravelPostRoute | null
  flightJourneys?: import('@/api/client').FlightJourney[]
  journey?: import('@/api/client').TrackingJourney
}

export const EMPTY_TRACKING_GEOMETRY: TripTrackingGeometry = {
  openingRoute: null,
}
