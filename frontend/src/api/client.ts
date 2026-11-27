import createClient from 'openapi-fetch'

import type { components, paths } from '@/api/types'

// A deployed OpenVoyage instance serves the UI and API from the same origin.
// Keeping that as the default means a build can be moved to another host
// without baking a backend address into its JavaScript bundle. In the
// Capacitor native shell there is no meaningful same-origin default (the
// webview's own origin is not the API), so the native settings UI can call
// setApiBaseUrl() to override this at runtime — see native/server-config.ts.
export const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL ?? window.location.origin

export function normalizeApiBaseUrl(baseUrl: string): string {
  const url = new URL(baseUrl)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Enter an HTTP or HTTPS server address without credentials, a query, or a fragment.')
  }
  return url.href.replace(/\/+$/, '')
}

let currentApiBaseUrl = normalizeApiBaseUrl(API_BASE_URL)

export function getApiBaseUrl(): string {
  return currentApiBaseUrl
}

export function setApiBaseUrl(nextBaseUrl: string): void {
  currentApiBaseUrl = normalizeApiBaseUrl(nextBaseUrl)
}

export const api = createClient<paths>({
  baseUrl: currentApiBaseUrl,
})

// openapi-fetch bakes the base URL into each client at creation time, so a
// runtime override (native "Server" field) needs to rewrite already-built
// request URLs rather than mutate `api` itself.
api.use({
  onRequest({ request }) {
    const target = new URL(request.url)
    const current = new URL(currentApiBaseUrl)
    if (target.origin === current.origin) {
      return undefined
    }
    return new Request(
      new URL(target.pathname + target.search, currentApiBaseUrl).toString(),
      request,
    )
  },
})

const API_V1_PREFIX = '/api/v1'
const SHARE_TOKEN_HEADER = 'X-Trip-Share-Token'
const API_REQUEST_TIMEOUT_MS = 10 * 1000

export type AuthTokens = components['schemas']['Token']
export type CurrentUser = components['schemas']['CurrentUserResponse']
export type SetupCreatePayload = components['schemas']['SetupCreateRequest']
export type SetupStatus = components['schemas']['SetupStatusResponse']
export type ServerVersion = components['schemas']['ServerVersionResponse']
export type SoftwareUpdate = components['schemas']['SoftwareUpdateResponse']

export function getServerVersion(signal?: AbortSignal): Promise<ServerVersion> {
  return requestJson(`${API_V1_PREFIX}/server/version`, { signal })
}

export function getSoftwareUpdates(accessToken: string, signal?: AbortSignal): Promise<SoftwareUpdate> {
  return requestJson(`${API_V1_PREFIX}/admin/updates`, { accessToken, signal })
}
export type User = components['schemas']['UserResponse']
export type Trip = components['schemas']['TripResponse']
export type TripCreatePayload = components['schemas']['TripCreateRequest']
export type TripSortField = components['schemas']['TripSortField']
export type TripStatusFilter = components['schemas']['TripStatusFilter']
export type TripVisibility = components['schemas']['TripVisibility']
export type GeoJsonLineString = components['schemas']['GeoJsonLineString']
export type Itinerary = components['schemas']['ItineraryResponse']
export type RouteOverview = components['schemas']['RouteOverviewResponse']
export type ConnectionDeletionSummary = { from: string; to: string }
export type ConnectionDeletionConfirmation = (connections: ConnectionDeletionSummary[]) => Promise<boolean>
export class ItineraryMutationCancelledError extends Error {}
export type ItineraryStop = components['schemas']['ItineraryStopResponse']
export type PlanningSegment = components['schemas']['SegmentIntent']
export type PlanningPreview = components['schemas']['PreviewResponse']
export type FlightLookupResult = components['schemas']['FlightLookupResponse']
export type FlightLookupPayload = components['schemas']['FlightLookupRequest']
export type PlanningEndpoint = components['schemas']['Endpoint']
export type ItineraryConnection =
  components['schemas']['ItineraryConnectionResponse']
export type ItineraryConnectionRoute =
  components['schemas']['ItineraryConnectionRouteResponse']
export type ItineraryRouteType = components['schemas']['ItineraryRouteType']
export type ItineraryStopCreatePayload =
  components['schemas']['ItineraryStopCreateRequest']
export type ItineraryStopUpdatePayload =
  components['schemas']['ItineraryStopUpdateRequest']
export type StopNotes = components['schemas']['StopNotesResponse']
export type Stay = components['schemas']['StayResponse']
export type StayCreatePayload = components['schemas']['StayCreateRequest']
export type StayUpdatePayload = components['schemas']['StayUpdateRequest']
export type ItineraryConnectionReplacePayload =
  components['schemas']['ItineraryConnectionReplaceRequest']
export type Media = components['schemas']['MediaResponse']
export type MediaUploadResponse = components['schemas']['MediaUploadResponse']
export type MediaUploadProgress = {
  lengthComputable: boolean
  loaded: number
  progress: number | null
  total: number | null
}
export type AdminSetting = components['schemas']['AdminSettingResponse']
export type AdminSettingsList =
  components['schemas']['AdminSettingsListResponse']
export type AdminSettingUpdatePayload =
  components['schemas']['AppSettingUpdateRequest']
export type AdminUser = components['schemas']['AdminUserResponse']
export type AdminUserCreatePayload =
  components['schemas']['AdminUserCreateRequest']
export type AdminUserDeleteResult =
  components['schemas']['AdminUserDeleteResponse']
export type AdminUserDeletionImpact =
  components['schemas']['AdminUserDeletionImpactResponse']
export type AdminUserUpdatePayload =
  components['schemas']['AdminUserUpdateRequest']
export type AdminUserPasswordSetPayload =
  components['schemas']['AdminUserPasswordSetRequest']
export type AdminUsersList = components['schemas']['AdminUsersListResponse']
export type PublicSettings = components['schemas']['PublicSettingsResponse']
export type SettingValidation = NonNullable<AdminSetting['validation']>
export type SettingValueType = components['schemas']['SettingValueType']
export type SettingVisibility = components['schemas']['SettingVisibility']
export type Place = components['schemas']['PlaceResponse']
export type ReverseGeocodeResult =
  components['schemas']['ReverseGeocodeResponse']
export type PlaceTimezone = components['schemas']['TimezoneResponse']
export type Post = components['schemas']['PostResponse']
export type PostCreatePayload = components['schemas']['PostCreateRequest']
export type PostTimelineEntry =
  components['schemas']['PostTimelineEntryResponse']
export type PostTimelineRoute =
  components['schemas']['PostTimelineRouteResponse']
export type PostTimelineOpeningRoute =
  components['schemas']['PostTimelineOpeningRouteResponse']
export type PostTimeline = components['schemas']['PostTimelineResponse']
export type TrackedFlight = components['schemas']['TrackedFlightResponse']
export type FlightJourney = components['schemas']['FlightJourneyResponse']
export type TrackingJourney = components['schemas']['JourneyResponse']
export type PostTimelineRouteSegment =
  components['schemas']['PostTimelineRouteSegmentResponse']
export type GpsPrivacyZone = components['schemas']['GpsPrivacyZoneResponse']
export type GpsPrivacyZonePayload =
  components['schemas']['GpsPrivacyZoneRequest']
export type TripLiveLocationSettings =
  components['schemas']['TripLiveLocationSettingsResponse']
export type TrackingSession = components['schemas']['TrackingSessionResponse']
export type TrackSample = components['schemas']['TrackSampleResponse']
export type GpsPostCandidate = components['schemas']['GpsPostCandidateResponse']
export type TrackSamplePage =
  components['schemas']['CursorPaginatedResponse_TrackSampleResponse_']
export type TrackSampleBatchResult =
  components['schemas']['TrackSampleBatchResponse']
export type TrackSampleInput = components['schemas']['TrackSampleRequest']
export type TravelMode = components['schemas']['TravelMode']
export type PostUpdatePayload = components['schemas']['PostUpdateRequest']
export type PostSocialSummary = components['schemas']['PostSocialSummaryResponse']
export type PostComment = components['schemas']['PostCommentResponse']
export type PostCommentCreatePayload =
  components['schemas']['PostCommentCreateRequest']
export type PostCommentPage =
  components['schemas']['CursorPaginatedResponse_PostCommentResponse_']
export type PostCommentLikeSummary =
  components['schemas']['PostCommentLikeSummaryResponse']
export type PostCommentDeleteResponse =
  components['schemas']['PostCommentDeleteResponse']
export type UserProfileUpdatePayload =
  components['schemas']['UserProfileUpdateRequest']
export type PasswordChangePayload = components['schemas']['PasswordChangeRequest']
export type UserPreferences = components['schemas']['UserPreferencesResponse']
export type UserPreferencesPatch = components['schemas']['UserPreferencesPatch']
export type UserSummary = components['schemas']['UserSummaryResponse']
export type UserSearchResult = components['schemas']['UserSearchResultResponse']
export type UsernameAvailability =
  components['schemas']['UsernameAvailabilityResponse']
export type PaginatedPosts =
  components['schemas']['PaginatedResponse_PostResponse_']
export type PaginatedTrips =
  components['schemas']['PaginatedResponse_TripResponse_']
export type PaginatedUsers =
  components['schemas']['PaginatedResponse_UserSearchResultResponse_']
export type TripMember = components['schemas']['TripMemberResponse']
export type TripMemberCreatePayload =
  components['schemas']['TripMemberCreateRequest']
export type TripMemberUpdatePayload =
  components['schemas']['TripMemberUpdateRequest']
export type TripShareLink = components['schemas']['TripShareLinkResponse']
export type TripShareLinkCreatePayload =
  components['schemas']['TripShareLinkCreateRequest']
export type TripShareLinkCreateResponse =
  components['schemas']['TripShareLinkCreateResponse']
export type TripShareLinkUpdatePayload =
  components['schemas']['TripShareLinkUpdateRequest']
export type ShareLinkProfile = components['schemas']['ShareLinkProfileResponse']
export type ShareLinkDisplayNameUpdatePayload =
  components['schemas']['ShareLinkDisplayNameUpdateRequest']
export type TripUpdatePayload = components['schemas']['TripUpdateRequest']
export type TripViewer = components['schemas']['TripViewerResponse']
export type TripViewerCreatePayload =
  components['schemas']['TripViewerCreateRequest']
export type ImmichConnectionState =
  components['schemas']['ImmichConnectionStateResponse']
export type ImmichConnection = components['schemas']['ImmichConnectionResponse']
export type ImmichAlbum = components['schemas']['ImmichAlbumResponse']
export type ImmichAlbumLink = components['schemas']['ImmichAlbumLinkResponse']
export type ImmichAssetPage = components['schemas']['ImmichAssetPageResponse']
export type ImmichAsset = components['schemas']['ImmichAssetResponse']

type QueryValue = string | number | boolean | null | undefined

type ApiRequestOptions = {
  signal?: AbortSignal
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  accessToken?: string | null
  headers?: Record<string, string>
  ifMatchRevision?: number
  shareToken?: string | null
  query?: Record<string, QueryValue>
  json?: unknown
  formData?: FormData
  urlEncoded?: URLSearchParams
  timeoutMs?: number
  /** Let the request outlive the page, for saves sent while the tab closes. */
  keepalive?: boolean
}

type AuthTokenRefreshHandler = (options: {
  accessToken: string
  forceRefresh: boolean
}) => Promise<string | null>

type PasswordChangeRequiredHandler = () => void

let authTokenRefreshHandler: AuthTokenRefreshHandler | null = null
let passwordChangeRequiredHandler: PasswordChangeRequiredHandler | null = null

export class ApiError extends Error {
  readonly status: number
  readonly detail: unknown

  constructor(status: number, message: string, detail: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
  }
}

class ApiRequestTimeoutError extends Error {
  constructor() {
    super('The server did not respond in time. Please try again shortly.')
    this.name = 'ApiRequestTimeoutError'
  }
}

export function configureAuthTokenRefresh(
  handler: AuthTokenRefreshHandler | null,
) {
  authTokenRefreshHandler = handler
}

export function configurePasswordChangeRequired(
  handler: PasswordChangeRequiredHandler | null,
) {
  passwordChangeRequiredHandler = handler
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  return 'Something went wrong'
}

export async function login(
  email: string,
  password: string,
): Promise<AuthTokens> {
  const body = new URLSearchParams()
  body.set('username', email)
  body.set('password', password)

  return requestJson<AuthTokens>(`${API_V1_PREFIX}/login/access-token`, {
    method: 'POST',
    urlEncoded: body,
  })
}

export async function getSetupStatus(): Promise<SetupStatus> {
  return requestJson<SetupStatus>(`${API_V1_PREFIX}/admin/setup`)
}

export async function createSetupAdmin(
  payload: SetupCreatePayload,
): Promise<void> {
  await requestJson(`${API_V1_PREFIX}/admin/setup`, {
    method: 'POST',
    json: payload,
  })
}

export async function refreshAuthTokens(
  refreshToken: string,
): Promise<AuthTokens> {
  return requestJson<AuthTokens>(`${API_V1_PREFIX}/login/refresh-token`, {
    method: 'POST',
    json: {
      refresh_token: refreshToken,
    },
  })
}

export async function readCurrentUser(accessToken: string): Promise<CurrentUser> {
  return requestJson<CurrentUser>(`${API_V1_PREFIX}/users/me`, {
    accessToken,
  })
}

export async function changeOwnPassword(
  payload: PasswordChangePayload,
  accessToken: string,
): Promise<AuthTokens> {
  return requestJson<AuthTokens>(`${API_V1_PREFIX}/users/me/password`, {
    method: 'PUT',
    accessToken,
    json: payload,
  })
}

export async function signOutAllDevices(accessToken: string): Promise<void> {
  return requestJson<void>(`${API_V1_PREFIX}/users/me/sign-out-all`, {
    method: 'POST',
    accessToken,
  })
}

export type JobExecution = {
  id: string
  job_key: string
  trigger: 'SCHEDULED' | 'STARTUP' | 'MANUAL'
  status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'SKIPPED'
  requested_by: string | null
  summary: Record<string, unknown> | null
  error_message: string | null
  created_at: string
  started_at: string | null
  finished_at: string | null
}

export type ScheduledJob = {
  key: string
  name: string
  description: string
  schedule: {
    enabled: boolean
    cron: string
    timezone: string
    next_run_at: string | null
    error: string | null
  }
  defaults: {
    enabled: boolean
    cron: string
    timezone: string
  }
  executions: {
    active: JobExecution | null
    latest: JobExecution | null
  }
  audit: {
    updated_by: string | null
    updated_at: string
  }
}

export async function listJobs(accessToken: string): Promise<ScheduledJob[]> {
  const response = await requestJson<{ jobs: ScheduledJob[] }>(
    `${API_V1_PREFIX}/admin/jobs`,
    { accessToken },
  )
  return response.jobs
}

export async function updateJob(options: {
  accessToken: string
  key: string
  enabled: boolean
  cron: string
  timezone: string
}): Promise<ScheduledJob> {
  return requestJson<ScheduledJob>(
    `${API_V1_PREFIX}/admin/jobs/${encodeURIComponent(options.key)}`,
    {
      method: 'PATCH',
      accessToken: options.accessToken,
      json: {
        enabled: options.enabled,
        cron: options.cron,
        timezone: options.timezone,
      },
    },
  )
}

export async function resetJob(options: {
  accessToken: string
  key: string
}): Promise<ScheduledJob> {
  return requestJson<ScheduledJob>(
    `${API_V1_PREFIX}/admin/jobs/${encodeURIComponent(options.key)}/reset`,
    { method: 'POST', accessToken: options.accessToken },
  )
}

export async function runJob(options: {
  accessToken: string
  key: string
}): Promise<JobExecution> {
  return requestJson<JobExecution>(
    `${API_V1_PREFIX}/admin/jobs/${encodeURIComponent(options.key)}/executions`,
    { method: 'POST', accessToken: options.accessToken },
  )
}

export async function getJobExecution(options: {
  accessToken: string
  executionId: string
}): Promise<JobExecution> {
  return requestJson<JobExecution>(
    `${API_V1_PREFIX}/admin/job-executions/${encodeURIComponent(options.executionId)}`,
    { accessToken: options.accessToken },
  )
}

export async function listAdminSettings(
  accessToken: string,
): Promise<AdminSettingsList> {
  return requestJson<AdminSettingsList>(`${API_V1_PREFIX}/admin/settings`, {
    accessToken,
  })
}

export async function listAdminUsers(options: {
  accessToken: string
  page?: number
  pageSize?: number
  query?: string
  role?: 'ADMIN' | 'COMPANION' | 'USER'
}): Promise<AdminUsersList> {
  return requestJson<AdminUsersList>(`${API_V1_PREFIX}/admin/users`, {
    accessToken: options.accessToken,
    query: {
      page: options.page ?? 1,
      page_size: options.pageSize ?? 20,
      query: options.query || undefined,
      role: options.role,
    },
  })
}

export async function createAdminUser(options: {
  accessToken: string
  payload: AdminUserCreatePayload
}): Promise<AdminUser> {
  return requestJson<AdminUser>(`${API_V1_PREFIX}/admin/users`, {
    method: 'POST',
    accessToken: options.accessToken,
    json: options.payload,
  })
}

export async function updateAdminUser(options: {
  accessToken: string
  payload: AdminUserUpdatePayload
  userId: string
}): Promise<AdminUser> {
  return requestJson<AdminUser>(
    `${API_V1_PREFIX}/admin/users/${encodeURIComponent(options.userId)}`,
    {
      method: 'PATCH',
      accessToken: options.accessToken,
      json: options.payload,
    },
  )
}

export async function setAdminUserPassword(options: {
  accessToken: string
  payload: AdminUserPasswordSetPayload
  userId: string
}): Promise<void> {
  return requestJson<void>(
    `${API_V1_PREFIX}/admin/users/${encodeURIComponent(options.userId)}/password`,
    {
      method: 'PUT',
      accessToken: options.accessToken,
      json: options.payload,
    },
  )
}

export async function getAdminUserDeletionImpact(options: {
  accessToken: string
  userId: string
}): Promise<AdminUserDeletionImpact> {
  return requestJson<AdminUserDeletionImpact>(
    `${API_V1_PREFIX}/admin/users/${encodeURIComponent(options.userId)}/deletion-impact`,
    { accessToken: options.accessToken },
  )
}

export async function deleteAdminUser(options: {
  accessToken: string
  deleteContent?: boolean
  expectedDeletedTripCount?: number
  userId: string
}): Promise<AdminUserDeleteResult> {
  return requestJson<AdminUserDeleteResult>(
    `${API_V1_PREFIX}/admin/users/${encodeURIComponent(options.userId)}`,
    {
      method: 'DELETE',
      accessToken: options.accessToken,
      query: {
        delete_content: options.deleteContent ?? false,
        expected_deleted_trip_count: options.expectedDeletedTripCount,
      },
    },
  )
}

export async function getPublicSettings(): Promise<PublicSettings> {
  return requestJson<PublicSettings>(`${API_V1_PREFIX}/settings/public`)
}

export async function getImmichConnection(
  accessToken: string,
): Promise<ImmichConnectionState> {
  return requestJson<ImmichConnectionState>(`${API_V1_PREFIX}/users/me/immich`, {
    accessToken,
  })
}

export async function testImmichConnection(options: {
  accessToken: string
  apiKey: string
  serverUrl: string
}): Promise<void> {
  return requestJson<void>(`${API_V1_PREFIX}/users/me/immich/test`, {
    method: 'POST',
    accessToken: options.accessToken,
    json: { api_key: options.apiKey, server_url: options.serverUrl },
    timeoutMs: 35_000,
  })
}

export async function saveImmichConnection(options: {
  accessToken: string
  apiKey: string
  serverUrl: string
}): Promise<ImmichConnection> {
  return requestJson<ImmichConnection>(`${API_V1_PREFIX}/users/me/immich`, {
    method: 'PUT',
    accessToken: options.accessToken,
    json: { api_key: options.apiKey, server_url: options.serverUrl },
    timeoutMs: 35_000,
  })
}

export async function disconnectImmich(accessToken: string): Promise<void> {
  return requestJson<void>(`${API_V1_PREFIX}/users/me/immich`, {
    method: 'DELETE',
    accessToken,
  })
}

export async function listImmichAlbums(
  accessToken: string,
): Promise<ImmichAlbum[]> {
  return requestJson<ImmichAlbum[]>(`${API_V1_PREFIX}/users/me/immich/albums`, {
    accessToken,
    timeoutMs: 35_000,
  })
}

export async function listTripImmichAlbums(options: {
  accessToken: string
  tripId: string
}): Promise<ImmichAlbumLink[]> {
  return requestJson<ImmichAlbumLink[]>(
    `${API_V1_PREFIX}/trips/${options.tripId}/immich/albums`,
    { accessToken: options.accessToken, timeoutMs: 35_000 },
  )
}

export async function connectTripImmichAlbum(options: {
  accessToken: string
  albumId: string
  tripId: string
}): Promise<ImmichAlbumLink> {
  return requestJson<ImmichAlbumLink>(
    `${API_V1_PREFIX}/trips/${options.tripId}/immich/albums`,
    {
      method: 'POST',
      accessToken: options.accessToken,
      json: { album_id: options.albumId },
      timeoutMs: 35_000,
    },
  )
}

export async function removeTripImmichAlbum(options: {
  accessToken: string
  linkId: string
  tripId: string
}): Promise<void> {
  return requestJson<void>(
    `${API_V1_PREFIX}/trips/${options.tripId}/immich/albums/${options.linkId}`,
    { method: 'DELETE', accessToken: options.accessToken },
  )
}

export async function listTripImmichAssets(options: {
  accessToken: string
  cursor?: string | null
  linkId: string
  pageSize?: number
  tripId: string
}): Promise<ImmichAssetPage> {
  return requestJson<ImmichAssetPage>(
    `${API_V1_PREFIX}/trips/${options.tripId}/immich/albums/${options.linkId}/assets`,
    {
      accessToken: options.accessToken,
      query: { cursor: options.cursor ?? undefined, page_size: options.pageSize ?? 20 },
      timeoutMs: 35_000,
    },
  )
}

export async function fetchImmichAssetBlob(options: {
  accessToken: string
  url: string
}): Promise<Blob> {
  const requestedAccessToken = options.accessToken
  let accessToken = await resolveAccessToken(requestedAccessToken, false)
  const requestOptions: ApiRequestOptions = { accessToken, timeoutMs: 35_000 }
  const url = buildApiUrl(options.url)
  let response = await sendApiRequest(url, requestOptions, accessToken)
  if (response.status === 401) {
    const refreshed = await resolveAccessToken(accessToken, true)
    if (refreshed && refreshed !== accessToken) {
      accessToken = refreshed
      response = await sendApiRequest(url, requestOptions, accessToken)
    }
  }
  if (!response.ok) {
    throw await buildApiError(response)
  }
  return response.blob()
}

export async function importTripImmichAsset(options: {
  accessToken: string
  assetId: string
  linkId: string
  tripId: string
}): Promise<MediaUploadResponse> {
  return requestJson<MediaUploadResponse>(
    `${API_V1_PREFIX}/trips/${options.tripId}/immich/albums/${options.linkId}/imports`,
    {
      method: 'POST',
      accessToken: options.accessToken,
      json: { asset_id: options.assetId },
      timeoutMs: 310_000,
    },
  )
}

export async function updateAdminSetting(options: {
  accessToken: string
  key: string
  value: AdminSettingUpdatePayload['value']
}): Promise<AdminSetting> {
  return requestJson<AdminSetting>(
    `${API_V1_PREFIX}/admin/settings/${encodeURIComponent(options.key)}`,
    {
      accessToken: options.accessToken,
      json: { value: options.value },
      method: 'PATCH',
    },
  )
}

export async function resetAdminSetting(options: {
  accessToken: string
  key: string
}): Promise<AdminSetting> {
  return requestJson<AdminSetting>(
    `${API_V1_PREFIX}/admin/settings/${encodeURIComponent(options.key)}/reset`,
    {
      accessToken: options.accessToken,
      method: 'POST',
    },
  )
}

export async function geocodePlaces(options: {
  accessToken: string | null
  type?: 'AIRPORT'
  countryCode?: string | null
  limit?: number
  query: string
}): Promise<Place[]> {
  return requestJson<Place[]>(`${API_V1_PREFIX}/places/geocode`, {
    accessToken: options.accessToken,
    query: {
      type: options.type,
      country_code: options.countryCode,
      limit: options.limit ?? 10,
      query: options.query,
    },
  })
}

export async function reverseGeocodePlaces(options: {
  accessToken: string | null
  latitude: number
  limit?: number
  longitude: number
  maxDistanceKm?: number | null
}): Promise<ReverseGeocodeResult[]> {
  return requestJson<ReverseGeocodeResult[]>(
    `${API_V1_PREFIX}/places/reverse-geocode`,
    {
      accessToken: options.accessToken,
      query: {
        latitude: options.latitude,
        limit: options.limit ?? 1,
        longitude: options.longitude,
        max_distance_km: options.maxDistanceKm,
      },
    },
  )
}

/** IANA time zone at a point, e.g. `Asia/Tokyo` (the post form's hint). */
export async function getPlaceTimezone(options: {
  accessToken: string | null
  latitude: number
  longitude: number
  signal?: AbortSignal
}): Promise<string> {
  const response = await requestJson<PlaceTimezone>(
    `${API_V1_PREFIX}/places/timezone`,
    {
      accessToken: options.accessToken,
      query: { latitude: options.latitude, longitude: options.longitude },
      signal: options.signal,
    },
  )
  return response.timezone
}

export async function updateUserProfile(
  payload: UserProfileUpdatePayload,
  accessToken: string,
): Promise<CurrentUser> {
  return requestJson<CurrentUser>(`${API_V1_PREFIX}/users/me`, {
    method: 'PATCH',
    accessToken,
    json: payload,
  })
}

export async function getUserPreferences(
  accessToken: string,
): Promise<UserPreferences> {
  return requestJson<UserPreferences>(`${API_V1_PREFIX}/users/me/preferences`, {
    accessToken,
  })
}

export async function patchUserPreferences(
  payload: UserPreferencesPatch,
  accessToken: string,
): Promise<UserPreferences> {
  return requestJson<UserPreferences>(`${API_V1_PREFIX}/users/me/preferences`, {
    method: 'PATCH',
    accessToken,
    json: payload,
  })
}

export async function checkUsernameAvailability(options: {
  accessToken?: string | null
  username: string
}): Promise<UsernameAvailability> {
  return requestJson<UsernameAvailability>(
    `${API_V1_PREFIX}/users/username-availability`,
    {
      accessToken: options.accessToken,
      query: {
        username: options.username,
      },
    },
  )
}

export async function searchUsers(options: {
  accessToken: string
  excludeCurrentUser?: boolean
  page?: number
  pageSize?: number
  query: string
}): Promise<PaginatedUsers> {
  return requestJson<PaginatedUsers>(`${API_V1_PREFIX}/users`, {
    accessToken: options.accessToken,
    query: {
      exclude_current_user: options.excludeCurrentUser,
      page: options.page ?? 1,
      page_size: options.pageSize ?? 10,
      query: options.query,
    },
  })
}

export async function getUserByUsername(username: string): Promise<User> {
  return requestJson<User>(
    `${API_V1_PREFIX}/users/by-username/${encodeURIComponent(username)}`,
  )
}

export async function listTrips(options: {
  accessToken?: string | null
  page?: number
  pageSize?: number
  sortBy?: TripSortField
  sortOrder?: 'asc' | 'desc'
  status?: TripStatusFilter
  userId: string
}): Promise<PaginatedTrips> {
  return requestJson<PaginatedTrips>(`${API_V1_PREFIX}/trips`, {
    accessToken: options.accessToken,
    query: {
      user_id: options.userId,
      sort_by: options.sortBy,
      sort_order: options.sortOrder,
      status: options.status,
      page: options.page ?? 1,
      page_size: options.pageSize ?? 50,
    },
  })
}

export async function uploadMedia(
  file: File,
  accessToken: string,
  options: { signal?: AbortSignal; onStatus?: (media: Media) => void } = {},
): Promise<string> {
  const response = await uploadMediaWithProgress({ accessToken, file, signal: options.signal })
  return (await waitForMediaReady({ ...options, accessToken, media: response })).id
}

export const MEDIA_PROCESSING_FAILED_MESSAGE = 'Processing failed. Remove this file and upload it again.'

export class MediaProcessingFailedError extends Error {
  constructor() {
    super(MEDIA_PROCESSING_FAILED_MESSAGE)
    this.name = 'MediaProcessingFailedError'
  }
}

export async function getMedia(mediaId: string, accessToken: string, signal?: AbortSignal): Promise<Media> {
  return requestJson<Media>(`${API_V1_PREFIX}/media/${encodeURIComponent(mediaId)}`, {
    accessToken, signal,
  })
}

export async function waitForMediaReady(options: {
  media: Media
  accessToken: string
  signal?: AbortSignal
  onStatus?: (media: Media) => void
}): Promise<Media> {
  let media = options.media
  while (true) {
    if (options.signal?.aborted) throw createAbortError()
    options.onStatus?.(media)
    if (media.status === 'READY') return media
    if (media.status === 'FAILED') throw new MediaProcessingFailedError()
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        window.clearTimeout(timer)
        reject(createAbortError())
      }
      const timer = window.setTimeout(() => {
        options.signal?.removeEventListener('abort', cancel)
        resolve()
      }, 2000)
      options.signal?.addEventListener('abort', cancel, { once: true })
    })
    try {
      media = await getMedia(media.id, options.accessToken, options.signal)
    } catch (error) {
      if (options.signal?.aborted) throw createAbortError()
      // Interrupted network requests leave processing pending and resume polling.
      if (error instanceof ApiError && error.status < 500 && ![408, 429].includes(error.status)) throw error
      if (!(error instanceof ApiError || error instanceof TypeError || error instanceof ApiRequestTimeoutError)) throw error
    }
  }
}

export async function uploadMediaWithProgress(options: {
  accessToken: string
  file: File
  onProgress?: (progress: MediaUploadProgress) => void
  signal?: AbortSignal
}): Promise<MediaUploadResponse> {
  const requestedAccessToken = options.accessToken
  let accessToken = await resolveAccessToken(requestedAccessToken, false)

  try {
    return await sendMediaUploadRequest(options, accessToken)
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) {
      throw error
    }

    const refreshedAccessToken = await resolveAccessToken(accessToken, true)
    if (!refreshedAccessToken || refreshedAccessToken === accessToken) {
      throw error
    }

    accessToken = refreshedAccessToken
    return sendMediaUploadRequest(options, accessToken)
  }
}

export async function createTrip(
  payload: TripCreatePayload,
  accessToken: string,
): Promise<Trip> {
  return requestJson<Trip>(`${API_V1_PREFIX}/trips`, {
    method: 'POST',
    accessToken,
    json: payload,
  })
}

export async function updateTrip(options: {
  tripId: string
  payload: TripUpdatePayload
  accessToken: string
}): Promise<Trip> {
  return requestJson<Trip>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}`,
    {
      method: 'PATCH',
      accessToken: options.accessToken,
      json: options.payload,
    },
  )
}

export async function deleteTrip(options: {
  tripId: string
  accessToken: string
}): Promise<void> {
  return requestJson<void>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}`,
    {
      method: 'DELETE',
      accessToken: options.accessToken,
    },
  )
}

export async function getTrip(options: {
  tripId: string
  accessToken?: string | null
  shareToken?: string | null
}): Promise<Trip> {
  return requestJson<Trip>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}`,
    {
      accessToken: options.accessToken,
      shareToken: options.shareToken,
    },
  )
}

export async function listTripMembers(options: {
  tripId: string
  accessToken?: string | null
  shareToken?: string | null
}): Promise<TripMember[]> {
  return requestJson<TripMember[]>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/members`,
    {
      accessToken: options.accessToken,
      shareToken: options.shareToken,
    },
  )
}

export async function addTripMember(options: {
  tripId: string
  payload: TripMemberCreatePayload
  accessToken: string
}): Promise<TripMember> {
  return requestJson<TripMember>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/members`,
    {
      method: 'POST',
      accessToken: options.accessToken,
      json: options.payload,
    },
  )
}

export async function updateTripMember(options: {
  tripId: string
  userId: string
  payload: TripMemberUpdatePayload
  accessToken: string
}): Promise<TripMember> {
  const tripId = encodeURIComponent(options.tripId)
  const userId = encodeURIComponent(options.userId)

  return requestJson<TripMember>(`${API_V1_PREFIX}/trips/${tripId}/members/${userId}`, {
    method: 'PATCH',
    accessToken: options.accessToken,
    json: options.payload,
  })
}

export async function removeTripMember(options: {
  tripId: string
  userId: string
  accessToken: string
}): Promise<void> {
  const tripId = encodeURIComponent(options.tripId)
  const userId = encodeURIComponent(options.userId)

  return requestJson<void>(`${API_V1_PREFIX}/trips/${tripId}/members/${userId}`, {
    method: 'DELETE',
    accessToken: options.accessToken,
  })
}

export async function listTripViewers(options: {
  tripId: string
  accessToken: string
}): Promise<TripViewer[]> {
  return requestJson<TripViewer[]>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/viewers`,
    {
      accessToken: options.accessToken,
    },
  )
}

export async function addTripViewer(options: {
  tripId: string
  payload: TripViewerCreatePayload
  accessToken: string
}): Promise<TripViewer> {
  return requestJson<TripViewer>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/viewers`,
    {
      method: 'POST',
      accessToken: options.accessToken,
      json: options.payload,
    },
  )
}

export async function removeTripViewer(options: {
  tripId: string
  userId: string
  accessToken: string
}): Promise<void> {
  const tripId = encodeURIComponent(options.tripId)
  const userId = encodeURIComponent(options.userId)

  return requestJson<void>(`${API_V1_PREFIX}/trips/${tripId}/viewers/${userId}`, {
    method: 'DELETE',
    accessToken: options.accessToken,
  })
}

export async function listTripShareLinks(options: {
  tripId: string
  accessToken: string
}): Promise<TripShareLink[]> {
  return requestJson<TripShareLink[]>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/share-links`,
    {
      accessToken: options.accessToken,
    },
  )
}

export async function createTripShareLink(options: {
  tripId: string
  payload: TripShareLinkCreatePayload
  accessToken: string
}): Promise<TripShareLinkCreateResponse> {
  return requestJson<TripShareLinkCreateResponse>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/share-links`,
    {
      method: 'POST',
      accessToken: options.accessToken,
      json: options.payload,
    },
  )
}

export async function revokeTripShareLink(options: {
  tripId: string
  shareLinkId: string
  accessToken: string
}): Promise<TripShareLink> {
  const tripId = encodeURIComponent(options.tripId)
  const shareLinkId = encodeURIComponent(options.shareLinkId)

  return requestJson<TripShareLink>(
    `${API_V1_PREFIX}/trips/${tripId}/share-links/${shareLinkId}`,
    {
      method: 'PATCH',
      accessToken: options.accessToken,
      json: { revoked: true },
    },
  )
}

export async function restoreTripShareLink(options: {
  tripId: string
  shareLinkId: string
  accessToken: string
}): Promise<TripShareLink> {
  const tripId = encodeURIComponent(options.tripId)
  const shareLinkId = encodeURIComponent(options.shareLinkId)

  return requestJson<TripShareLink>(
    `${API_V1_PREFIX}/trips/${tripId}/share-links/${shareLinkId}`,
    {
      method: 'PATCH',
      accessToken: options.accessToken,
      json: { revoked: false },
    },
  )
}

export async function deleteTripShareLink(options: {
  tripId: string
  shareLinkId: string
  accessToken: string
}): Promise<void> {
  const tripId = encodeURIComponent(options.tripId)
  const shareLinkId = encodeURIComponent(options.shareLinkId)

  return requestJson<void>(
    `${API_V1_PREFIX}/trips/${tripId}/share-links/${shareLinkId}`,
    {
      method: 'DELETE',
      accessToken: options.accessToken,
    },
  )
}

export async function updateTripShareLink(options: {
  tripId: string
  shareLinkId: string
  payload: TripShareLinkUpdatePayload
  accessToken: string
}): Promise<TripShareLink> {
  return requestJson<TripShareLink>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/share-links/${encodeURIComponent(options.shareLinkId)}`,
    { method: 'PATCH', accessToken: options.accessToken, json: options.payload },
  )
}

export async function getShareLinkProfile(options: {
  tripId: string
  shareToken: string
}): Promise<ShareLinkProfile> {
  return requestJson<ShareLinkProfile>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/share-link-profile`,
    { shareToken: options.shareToken },
  )
}

export async function updateShareLinkDisplayName(options: {
  tripId: string
  shareToken: string
  displayName: string
}): Promise<ShareLinkProfile> {
  return requestJson<ShareLinkProfile>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/share-link-profile`,
    {
      method: 'PATCH',
      shareToken: options.shareToken,
      json: { display_name: options.displayName },
    },
  )
}

export async function getRouteOverview(options: {
  tripId: string
  accessToken?: string | null
  shareToken?: string | null
}): Promise<RouteOverview> {
  return requestJson<RouteOverview>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/itinerary/overview`,
    { accessToken: options.accessToken, shareToken: options.shareToken },
  )
}

export async function getItinerary(options: {
  tripId: string
  accessToken?: string | null
  shareToken?: string | null
}): Promise<Itinerary> {
  return requestJson<Itinerary>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/itinerary`,
    {
      accessToken: options.accessToken,
      shareToken: options.shareToken,
    },
  )
}

export async function createItineraryStop(options: {
  tripId: string
  payload: ItineraryStopCreatePayload
  accessToken: string
  itineraryRevision: number
  onConfirmConnectionDeletion?: ConnectionDeletionConfirmation
}): Promise<Itinerary> {
  return requestItineraryMutation(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/itinerary/stops`,
    {
      method: 'POST',
      accessToken: options.accessToken,
      ifMatchRevision: options.itineraryRevision,
      json: options.payload,
    },
    options.onConfirmConnectionDeletion,
  )
}

export async function updateItineraryStop(options: {
  tripId: string
  stopId: string
  payload: ItineraryStopUpdatePayload
  accessToken: string
  itineraryRevision: number
  onConfirmConnectionDeletion?: ConnectionDeletionConfirmation
}): Promise<Itinerary> {
  const tripId = encodeURIComponent(options.tripId)
  const stopId = encodeURIComponent(options.stopId)

  return requestItineraryMutation(
    `${API_V1_PREFIX}/trips/${tripId}/itinerary/stops/${stopId}`,
    {
      method: 'PATCH',
      accessToken: options.accessToken,
      ifMatchRevision: options.itineraryRevision,
      json: options.payload,
    },
    options.onConfirmConnectionDeletion,
  )
}

/** Save a stop's notes. No revision: notes never clash with other edits. */
export async function saveStopNotes(options: {
  tripId: string
  stopId: string
  accessToken: string
  notes: string
  basedOn: string | null
  keepalive?: boolean
}): Promise<StopNotes> {
  return requestJson<StopNotes>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/itinerary/stops/${encodeURIComponent(options.stopId)}/notes`,
    {
      method: 'PUT',
      accessToken: options.accessToken,
      json: { notes: options.notes, based_on: options.basedOn },
      keepalive: options.keepalive,
    },
  )
}

export type StopPhoto = components['schemas']['StopPhotoResponse']
export type AddressResult = components['schemas']['AddressResponse']

/** The stop card's header photo, or null for the designed header. */
export async function getStopPhoto(options: {
  tripId: string
  stopId: string
  accessToken: string | null
  signal?: AbortSignal
}): Promise<StopPhoto | null> {
  return requestJson<StopPhoto | null>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/itinerary/stops/${encodeURIComponent(options.stopId)}/photo`,
    { accessToken: options.accessToken, signal: options.signal },
  )
}

function addressUrl(tripId: string, kind: 'geocode' | 'reverse-geocode') {
  return `${API_V1_PREFIX}/trips/${encodeURIComponent(tripId)}/itinerary/addresses/${kind}`
}

/** Hotel and address search for stays, through our server. */
export async function geocodeAddresses(options: {
  tripId: string
  accessToken: string | null
  query: string
  near?: { latitude: number; longitude: number } | null
  limit?: number
  signal?: AbortSignal
}): Promise<AddressResult[]> {
  return requestJson<AddressResult[]>(addressUrl(options.tripId, 'geocode'), {
    accessToken: options.accessToken,
    signal: options.signal,
    query: {
      query: options.query,
      near_latitude: options.near?.latitude,
      near_longitude: options.near?.longitude,
      limit: options.limit ?? 5,
    },
  })
}

/** The address at a dropped stay pin, or null. */
export async function reverseGeocodeAddress(options: {
  tripId: string
  accessToken: string | null
  latitude: number
  longitude: number
  signal?: AbortSignal
}): Promise<AddressResult | null> {
  return requestJson<AddressResult | null>(addressUrl(options.tripId, 'reverse-geocode'), {
    accessToken: options.accessToken,
    signal: options.signal,
    query: { latitude: options.latitude, longitude: options.longitude },
  })
}

function stayUrl(tripId: string, stayId?: string) {
  return `${API_V1_PREFIX}/trips/${encodeURIComponent(tripId)}/itinerary/stays${stayId ? '/' + encodeURIComponent(stayId) : ''}`
}

/** Stays work like stops: members only, with the itinerary revision. */
export async function createStay(options: {
  tripId: string; payload: StayCreatePayload; accessToken: string; itineraryRevision: number
}): Promise<Itinerary> {
  return requestItineraryMutation(stayUrl(options.tripId), {
    method: 'POST', accessToken: options.accessToken, ifMatchRevision: options.itineraryRevision, json: options.payload,
  })
}

export async function updateStay(options: {
  tripId: string; stayId: string; payload: StayUpdatePayload; accessToken: string; itineraryRevision: number
}): Promise<Itinerary> {
  return requestItineraryMutation(stayUrl(options.tripId, options.stayId), {
    method: 'PATCH', accessToken: options.accessToken, ifMatchRevision: options.itineraryRevision, json: options.payload,
  })
}

export async function deleteStay(options: {
  tripId: string; stayId: string; accessToken: string; itineraryRevision: number
}): Promise<Itinerary> {
  return requestItineraryMutation(stayUrl(options.tripId, options.stayId), {
    method: 'DELETE', accessToken: options.accessToken, ifMatchRevision: options.itineraryRevision,
  })
}

export async function deleteItineraryStop(options: {
  tripId: string
  stopId: string
  accessToken: string
  itineraryRevision: number
  onConfirmConnectionDeletion?: ConnectionDeletionConfirmation
}): Promise<Itinerary> {
  const tripId = encodeURIComponent(options.tripId)
  const stopId = encodeURIComponent(options.stopId)

  return requestItineraryMutation(
    `${API_V1_PREFIX}/trips/${tripId}/itinerary/stops/${stopId}`,
    {
      method: 'DELETE',
      accessToken: options.accessToken,
      ifMatchRevision: options.itineraryRevision,
    },
    options.onConfirmConnectionDeletion,
  )
}

export async function createItineraryConnection(options: {
  tripId: string; payload: ItineraryConnectionReplacePayload; accessToken: string; itineraryRevision: number
}): Promise<{ itineraryRevision: number; connection: ItineraryConnection }> {
  const result = await requestJson<components['schemas']['ConnectionMutationResponse']>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/itinerary/connections`,
    { method: 'POST', accessToken: options.accessToken, ifMatchRevision: options.itineraryRevision, json: options.payload },
  )
  return { itineraryRevision: result.itinerary_revision, connection: result.connection }
}

export async function deleteItineraryConnection(options: {
  tripId: string; connectionId: string; accessToken: string; itineraryRevision: number
  confirmConnectionDeletion?: boolean
  onConfirmConnectionDeletion?: ConnectionDeletionConfirmation
}): Promise<Itinerary> {
  const url = `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/itinerary/connections/${encodeURIComponent(options.connectionId)}`
  const request: ApiRequestOptions = { method: 'DELETE', accessToken: options.accessToken, ifMatchRevision: options.itineraryRevision,
    query: options.confirmConnectionDeletion ? { confirm_connection_deletion: true } : undefined }
  if (options.confirmConnectionDeletion) return requestJson<Itinerary>(url, request)
  return requestItineraryMutation(
    url, request, options.onConfirmConnectionDeletion,
  )
}

export async function replaceItineraryConnection(options: {
  tripId: string
  connectionId: string
  payload: ItineraryConnectionReplacePayload
  accessToken: string
  itineraryRevision: number
}): Promise<{ itineraryRevision: number; connection: ItineraryConnection }> {
  const tripId = encodeURIComponent(options.tripId)
  const connectionId = encodeURIComponent(options.connectionId)

  const result = await requestJson<components['schemas']['ConnectionMutationResponse']>(
    `${API_V1_PREFIX}/trips/${tripId}/itinerary/connections/${connectionId}`,
    {
      method: 'PUT',
      accessToken: options.accessToken,
      ifMatchRevision: options.itineraryRevision,
      json: options.payload,
    },
  )

  return {
    itineraryRevision: result.itinerary_revision,
    connection: result.connection,
  }
}

export async function refreshItineraryConnectionRoute(options: {
  tripId: string
  connectionId: string
  itineraryRevision: number
  accessToken: string
}): Promise<{ itineraryRevision: number; connection: ItineraryConnection }> {
  const tripId = encodeURIComponent(options.tripId)
  const connectionId = encodeURIComponent(options.connectionId)

  const result = await requestJson<components['schemas']['ConnectionMutationResponse']>(
    `${API_V1_PREFIX}/trips/${tripId}/itinerary/connections/${connectionId}/route-refresh`,
    {
      method: 'POST',
      ifMatchRevision: options.itineraryRevision,
      timeoutMs: 35_000,
      accessToken: options.accessToken,
    },
  )

  return {
    itineraryRevision: result.itinerary_revision,
    connection: result.connection,
  }
}

export async function listPosts(options: {
  tripId: string
  accessToken?: string | null
  page?: number
  pageSize?: number
  shareToken?: string | null
  sortBy?: components['schemas']['PostSortField']
  sortOrder?: 'asc' | 'desc'
  status?: components['schemas']['PostStatusFilter']
}): Promise<PaginatedPosts> {
  return requestJson<PaginatedPosts>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/posts`,
    {
      accessToken: options.accessToken,
      shareToken: options.shareToken,
      query: {
        page: options.page ?? 1,
        page_size: options.pageSize ?? 50,
        sort_by: options.sortBy,
        sort_order: options.sortOrder,
        status: options.status,
      },
    },
  )
}

export async function likePost(options: {
  tripId: string
  postId: string
  accessToken?: string | null
  shareToken?: string | null
}): Promise<PostSocialSummary> {
  return requestJson<PostSocialSummary>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/posts/${encodeURIComponent(options.postId)}/like`,
    { method: 'PUT', accessToken: options.accessToken, shareToken: options.shareToken },
  )
}

export async function unlikePost(options: {
  tripId: string
  postId: string
  accessToken?: string | null
  shareToken?: string | null
}): Promise<PostSocialSummary> {
  return requestJson<PostSocialSummary>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/posts/${encodeURIComponent(options.postId)}/like`,
    { method: 'DELETE', accessToken: options.accessToken, shareToken: options.shareToken },
  )
}

export async function listPostComments(options: {
  tripId: string
  postId: string
  accessToken?: string | null
  shareToken?: string | null
  cursor?: string | null
  pageSize?: number
}): Promise<PostCommentPage> {
  return requestJson<PostCommentPage>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/posts/${encodeURIComponent(options.postId)}/comments`,
    {
      accessToken: options.accessToken,
      shareToken: options.shareToken,
      query: {
        cursor: options.cursor,
        page_size: options.pageSize,
      },
    },
  )
}

export async function createPostComment(options: {
  tripId: string
  postId: string
  payload: PostCommentCreatePayload
  accessToken?: string | null
  shareToken?: string | null
}): Promise<PostComment> {
  return requestJson<PostComment>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/posts/${encodeURIComponent(options.postId)}/comments`,
    { method: 'POST', accessToken: options.accessToken, shareToken: options.shareToken, json: options.payload },
  )
}

export async function deletePostComment(options: {
  tripId: string
  postId: string
  commentId: string
  accessToken?: string | null
  shareToken?: string | null
}): Promise<PostCommentDeleteResponse> {
  return requestJson<PostCommentDeleteResponse>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/posts/${encodeURIComponent(options.postId)}/comments/${encodeURIComponent(options.commentId)}`,
    { method: 'DELETE', accessToken: options.accessToken, shareToken: options.shareToken },
  )
}

export async function likePostComment(options: {
  tripId: string
  postId: string
  commentId: string
  accessToken?: string | null
  shareToken?: string | null
}): Promise<PostCommentLikeSummary> {
  return requestJson<PostCommentLikeSummary>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/posts/${encodeURIComponent(options.postId)}/comments/${encodeURIComponent(options.commentId)}/like`,
    { method: 'PUT', accessToken: options.accessToken, shareToken: options.shareToken },
  )
}

export async function unlikePostComment(options: {
  tripId: string
  postId: string
  commentId: string
  accessToken?: string | null
  shareToken?: string | null
}): Promise<PostCommentLikeSummary> {
  return requestJson<PostCommentLikeSummary>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/posts/${encodeURIComponent(options.postId)}/comments/${encodeURIComponent(options.commentId)}/like`,
    { method: 'DELETE', accessToken: options.accessToken, shareToken: options.shareToken },
  )
}

export async function getPostTimeline(options: {
  tripId: string
  accessToken?: string | null
  shareToken?: string | null
  status?: components['schemas']['PostStatusFilter']
}): Promise<PostTimeline> {
  return requestJson<PostTimeline>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/posts/timeline`,
    {
      accessToken: options.accessToken,
      shareToken: options.shareToken,
      query: {
        status: options.status,
      },
    },
  )
}

export async function createPost(options: {
  tripId: string
  payload: PostCreatePayload
  accessToken: string
}): Promise<Post> {
  return requestJson<Post>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/posts`,
    {
      method: 'POST',
      accessToken: options.accessToken,
      json: options.payload,
    },
  )
}

export async function getPost(options: {
  tripId: string
  postId: string
  accessToken?: string | null
  shareToken?: string | null
}): Promise<Post> {
  const tripId = encodeURIComponent(options.tripId)
  const postId = encodeURIComponent(options.postId)

  return requestJson<Post>(
    `${API_V1_PREFIX}/trips/${tripId}/posts/${postId}`,
    {
      accessToken: options.accessToken,
      shareToken: options.shareToken,
    },
  )
}

export async function updatePost(options: {
  tripId: string
  postId: string
  payload: PostUpdatePayload
  accessToken: string
  postRevision: number
}): Promise<Post> {
  const tripId = encodeURIComponent(options.tripId)
  const postId = encodeURIComponent(options.postId)

  return requestJson<Post>(`${API_V1_PREFIX}/trips/${tripId}/posts/${postId}`, {
    method: 'PATCH',
    accessToken: options.accessToken,
    ifMatchRevision: options.postRevision,
    json: options.payload,
  })
}

export async function deletePost(options: {
  tripId: string
  postId: string
  accessToken: string
  postRevision: number
}): Promise<void> {
  const tripId = encodeURIComponent(options.tripId)
  const postId = encodeURIComponent(options.postId)

  return requestJson<void>(`${API_V1_PREFIX}/trips/${tripId}/posts/${postId}`, {
    method: 'DELETE',
    accessToken: options.accessToken,
    ifMatchRevision: options.postRevision,
  })
}

export async function publishPost(options: {
  tripId: string
  postId: string
  accessToken: string
  postRevision: number
}): Promise<Post> {
  const tripId = encodeURIComponent(options.tripId)
  const postId = encodeURIComponent(options.postId)

  return requestJson<Post>(
    `${API_V1_PREFIX}/trips/${tripId}/posts/${postId}/publish`,
    {
      method: 'POST',
      accessToken: options.accessToken,
      ifMatchRevision: options.postRevision,
    },
  )
}

export async function unpublishPost(options: {
  tripId: string
  postId: string
  accessToken: string
  postRevision: number
}): Promise<Post> {
  const tripId = encodeURIComponent(options.tripId)
  const postId = encodeURIComponent(options.postId)

  return requestJson<Post>(
    `${API_V1_PREFIX}/trips/${tripId}/posts/${postId}/unpublish`,
    {
      method: 'POST',
      accessToken: options.accessToken,
      ifMatchRevision: options.postRevision,
    },
  )
}


// ---------------------------------------------------------------------------
// GPS tracking
//
// Zones live under the current user because their configuration never leaves
// the owning account. Everything else is trip-scoped.
// ---------------------------------------------------------------------------
export async function listGpsPrivacyZones(options: {
  accessToken: string
}): Promise<GpsPrivacyZone[]> {
  return requestJson<GpsPrivacyZone[]>(
    `${API_V1_PREFIX}/users/me/gps-privacy-zones`,
    { accessToken: options.accessToken },
  )
}

export async function createGpsPrivacyZone(options: {
  payload: GpsPrivacyZonePayload
  accessToken: string
}): Promise<GpsPrivacyZone> {
  const result = await requestJson<{ zone: GpsPrivacyZone }>(
    `${API_V1_PREFIX}/users/me/gps-privacy-zones`,
    {
      method: 'POST',
      accessToken: options.accessToken,
      json: options.payload,
    },
  )
  return result.zone
}

export async function replaceGpsPrivacyZone(options: {
  zoneId: string
  payload: GpsPrivacyZonePayload
  accessToken: string
}): Promise<GpsPrivacyZone> {
  const result = await requestJson<{ zone: GpsPrivacyZone }>(
    `${API_V1_PREFIX}/users/me/gps-privacy-zones/${encodeURIComponent(options.zoneId)}`,
    {
      method: 'PUT',
      accessToken: options.accessToken,
      json: options.payload,
    },
  )
  return result.zone
}

export async function deleteGpsPrivacyZone(options: {
  zoneId: string
  accessToken: string
}): Promise<void> {
  await requestJson<void>(
    `${API_V1_PREFIX}/users/me/gps-privacy-zones/${encodeURIComponent(options.zoneId)}`,
    { method: 'DELETE', accessToken: options.accessToken },
  )
}

export async function getTripLiveLocationSettings(options: {
  tripId: string
  accessToken: string
}): Promise<TripLiveLocationSettings> {
  return requestJson<TripLiveLocationSettings>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/live-location-settings`,
    { accessToken: options.accessToken },
  )
}

export async function replaceTripLiveLocationSettings(options: {
  tripId: string
  shareLiveLocation: boolean
  accessToken: string
}): Promise<TripLiveLocationSettings> {
  return requestJson<TripLiveLocationSettings>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/live-location-settings`,
    {
      method: 'PUT',
      accessToken: options.accessToken,
      json: { share_live_location: options.shareLiveLocation },
    },
  )
}

export async function listTrackingSessions(options: {
  tripId: string
  accessToken: string
}): Promise<TrackingSession[]> {
  const result = await requestJson<{ sessions: TrackingSession[] }>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/tracking/sessions`,
    { accessToken: options.accessToken },
  )
  return result.sessions
}

export async function listGpsPostCandidates(options: {
  tripId: string
  accessToken: string
}): Promise<GpsPostCandidate[]> {
  return requestJson<GpsPostCandidate[]>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/tracking/post-candidates`,
    { accessToken: options.accessToken },
  )
}

// Same request as listTrackingSessions, but also surfaces the response's
// Date header so the pre-start flow can run its clock-skew check (§3.1)
// without a second round trip.
export async function listTrackingSessionsWithServerDate(options: {
  tripId: string
  accessToken: string
}): Promise<{ sessions: TrackingSession[]; serverDate: Date | null }> {
  const { data, response } = await requestJsonResponse<{
    sessions: TrackingSession[]
  }>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/tracking/sessions`,
    { accessToken: options.accessToken },
  )
  const dateHeader = response.headers.get('Date')
  const serverDate = dateHeader ? new Date(dateHeader) : null
  return {
    serverDate: serverDate && !Number.isNaN(serverDate.getTime()) ? serverDate : null,
    sessions: data.sessions,
  }
}

export async function provisionTrackingUploadToken(options: { tripId: string; sessionId: string; accessToken: string }) {
  type UploadToken = components['schemas']['TrackingUploadTokenResponse']
  const t0 = performance.now()
  const { data, response } = await requestJsonResponse<UploadToken>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/tracking/sessions/${encodeURIComponent(options.sessionId)}/upload-token`,
    { method: 'POST', accessToken: options.accessToken },
  )
  const date = Date.parse(response.headers.get('Date') ?? '')
  const expires = Date.parse(data.expires_at)
  if (!Number.isFinite(date) || !Number.isFinite(expires) || data.token_type !== 'bearer' || !data.upload_token || data.trip_id !== options.tripId || data.session_id !== options.sessionId) throw new Error('Invalid upload authorization response')
  // Subtract rounding uncertainty and the entire round trip: expire conservatively.
  const remainingMs = Math.max(0, expires - date - 1000 - (performance.now() - t0))
  return { token: data, remainingMs }
}

export async function createTrackingSession(options: {
  tripId: string
  sessionId: string
  startedAt: string
  endedAt?: string | null
  accessToken: string
}): Promise<TrackingSession> {
  return requestJson<TrackingSession>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/tracking/sessions/${encodeURIComponent(options.sessionId)}`,
    {
      method: 'POST',
      accessToken: options.accessToken,
      json: {
        started_at: options.startedAt,
        ended_at: options.endedAt ?? null,
      },
    },
  )
}

export async function endTrackingSession(options: {
  tripId: string
  sessionId: string
  endedAt: string
  accessToken: string
}): Promise<TrackingSession> {
  return requestJson<TrackingSession>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/tracking/sessions/${encodeURIComponent(options.sessionId)}`,
    {
      method: 'PATCH',
      accessToken: options.accessToken,
      json: { ended_at: options.endedAt },
    },
  )
}

export async function deleteTrackingSession(options: {
  tripId: string
  sessionId: string
  accessToken: string
}): Promise<void> {
  await requestJson<void>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/tracking/sessions/${encodeURIComponent(options.sessionId)}`,
    { method: 'DELETE', accessToken: options.accessToken },
  )
}

export async function stopTrackingSession(options: {
  tripId: string
  sessionId: string
  accessToken: string
}): Promise<TrackingSession> {
  return requestJson<TrackingSession>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/tracking/sessions/${encodeURIComponent(options.sessionId)}/stop`,
    { method: 'POST', accessToken: options.accessToken },
  )
}

export type SessionPointReplacement =
  components['schemas']['TrackSessionPointReplacement']

export async function saveSessionPoints(options: {
  tripId: string
  sessionId: string
  accessToken: string
  points: SessionPointReplacement[]
}): Promise<void> {
  return requestJson<void>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/tracking/sessions/${encodeURIComponent(options.sessionId)}/points`,
    {
      method: 'PUT',
      accessToken: options.accessToken,
      json: { points: options.points },
    },
  )
}

// Also surfaces the response's Date header (same pattern as
// listTrackingSessionsWithServerDate) so the uploader can re-check clock
// skew whenever a batch comes back with a non-zero discarded count, without
// a second round trip (U1).
export async function uploadTrackSamples(options: {
  tripId: string
  sessionId: string
  samples: TrackSampleInput[]
  accessToken: string
}): Promise<{ result: TrackSampleBatchResult; serverDate: Date | null }> {
  const { data, response } = await requestJsonResponse<TrackSampleBatchResult>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/tracking/sessions/${encodeURIComponent(options.sessionId)}/samples/batch`,
    {
      method: 'POST',
      accessToken: options.accessToken,
      json: { samples: options.samples },
    },
  )
  const dateHeader = response.headers.get('Date')
  const serverDate = dateHeader ? new Date(dateHeader) : null
  return {
    result: data,
    serverDate: serverDate && !Number.isNaN(serverDate.getTime()) ? serverDate : null,
  }
}

export async function listTrackSamples(options: {
  tripId: string
  sessionId: string
  limit?: number
  cursor?: string | null
  accessToken: string
}): Promise<TrackSamplePage> {
  return requestJson<TrackSamplePage>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/tracking/sessions/${encodeURIComponent(options.sessionId)}/samples`,
    {
      accessToken: options.accessToken,
      query: {
        limit: options.limit,
        cursor: options.cursor ?? undefined,
      },
    },
  )
}

export type TrackSampleModeChange = components['schemas']['TrackSampleModeChange']

/**
 * Sets the mode of one recording's samples from a start sample to
 * `toSampleId`, or hands them back to detection with `travelMode: null`. The
 * range starts at `fromSampleId`, or right after `afterSampleId`.
 */
export async function updateSessionTravelModes(options: {
  tripId: string
  sessionId: string
  toSampleId: string
  travelMode: TravelMode | null
  accessToken: string
} & ({ fromSampleId: string; afterSampleId?: never } | { afterSampleId: string; fromSampleId?: never })): Promise<TrackSampleModeChange[]> {
  const result = await requestJson<{ changed: TrackSampleModeChange[] }>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/tracking/sessions/${encodeURIComponent(options.sessionId)}/travel-mode`,
    {
      method: 'PATCH',
      accessToken: options.accessToken,
      json: {
        ...(options.fromSampleId !== undefined
          ? { from_sample_id: options.fromSampleId }
          : { after_sample_id: options.afterSampleId }),
        to_sample_id: options.toSampleId,
        travel_mode: options.travelMode,
      },
    },
  )
  return result.changed
}

export async function deleteTrackSamples(options: {
  tripId: string
  sampleIds: string[]
  accessToken: string
}): Promise<number> {
  const result = await requestJson<{ deleted_count: number }>(
    `${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/tracking/samples/delete`,
    {
      method: 'POST',
      accessToken: options.accessToken,
      json: { sample_ids: options.sampleIds },
    },
  )
  return result.deleted_count
}

async function requestJson<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  return (await requestJsonResponse<T>(path, options)).data
}

async function requestJsonResponse<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<{ data: T; response: Response }> {
  const url = buildApiUrl(path, options.query)
  const requestedAccessToken = options.accessToken ?? null
  let accessToken = await resolveAccessToken(requestedAccessToken, false)

  let response = await sendApiRequest(url, options, accessToken)
  if (response.status === 401 && requestedAccessToken) {
    const refreshedAccessToken = await resolveAccessToken(accessToken, true)
    if (refreshedAccessToken && refreshedAccessToken !== accessToken) {
      accessToken = refreshedAccessToken
      response = await sendApiRequest(url, options, accessToken)
    }
  }

  if (!response.ok) {
    const error = await buildApiError(response)
    if (
      response.status === 403 &&
      error.message === 'Password change required'
    ) {
      passwordChangeRequiredHandler?.()
    }
    throw error
  }

  if (response.status === 204) {
    return { data: undefined as T, response }
  }

  const text = await response.text()
  return {
    data: (text ? JSON.parse(text) : undefined) as T,
    response,
  }
}

async function resolveAccessToken(
  accessToken: string | null,
  forceRefresh: boolean,
) {
  if (!accessToken || !authTokenRefreshHandler) {
    return accessToken
  }

  return authTokenRefreshHandler({
    accessToken,
    forceRefresh,
  })
}

async function sendApiRequest(
  url: string,
  options: ApiRequestOptions,
  accessToken: string | null,
) {
  const headers = new Headers()
  let body: BodyInit | undefined

  for (const [key, value] of Object.entries(options.headers ?? {})) {
    headers.set(key, value)
  }
  if (accessToken) {
    headers.set('Authorization', `Bearer ${accessToken}`)
  }
  if (options.ifMatchRevision !== undefined) {
    headers.set('If-Match', `"${options.ifMatchRevision}"`)
  }
  if (options.shareToken) {
    headers.set(SHARE_TOKEN_HEADER, options.shareToken)
  }
  if (options.json !== undefined) {
    headers.set('Content-Type', 'application/json')
    body = JSON.stringify(options.json)
  }
  if (options.formData) {
    body = options.formData
  }
  if (options.urlEncoded) {
    headers.set('Content-Type', 'application/x-www-form-urlencoded')
    body = options.urlEncoded
  }

  const controller = new AbortController()
  const abortRequest = () => controller.abort()
  if (options.signal?.aborted) throw createAbortError()
  options.signal?.addEventListener('abort', abortRequest, { once: true })
  const timeout = window.setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? API_REQUEST_TIMEOUT_MS,
  )

  try {
    return await fetch(url, {
      method: options.method ?? 'GET',
      headers,
      body,
      keepalive: options.keepalive,
      signal: controller.signal,
    })
  } catch (error) {
    if (options.signal?.aborted) throw createAbortError()
    if (controller.signal.aborted) {
      throw new ApiRequestTimeoutError()
    }
    throw error
  } finally {
    options.signal?.removeEventListener('abort', abortRequest)
    window.clearTimeout(timeout)
  }
}

function sendMediaUploadRequest(
  options: {
    file: File
    onProgress?: (progress: MediaUploadProgress) => void
    signal?: AbortSignal
  },
  accessToken: string | null,
): Promise<MediaUploadResponse> {
  if (options.signal?.aborted) {
    return Promise.reject(createAbortError())
  }

  return new Promise((resolve, reject) => {
    const formData = new FormData()
    formData.set('file', options.file)

    const xhr = new XMLHttpRequest()

    function cleanup() {
      options.signal?.removeEventListener('abort', abortUpload)
    }

    function rejectWith(error: unknown) {
      cleanup()
      reject(error)
    }

    function abortUpload() {
      xhr.abort()
    }

    options.signal?.addEventListener('abort', abortUpload, { once: true })

    xhr.upload.onprogress = (event) => {
      const total = event.lengthComputable && event.total > 0 ? event.total : null
      options.onProgress?.({
        lengthComputable: event.lengthComputable,
        loaded: event.loaded,
        progress: total === null ? null : event.loaded / total,
        total,
      })
    }

    xhr.onload = () => {
      cleanup()
      if (xhr.status < 200 || xhr.status >= 300) {
        const detail = readXhrDetail(xhr)
        reject(new ApiError(xhr.status, detailToMessage(detail), detail))
        return
      }

      try {
        resolve(JSON.parse(xhr.responseText) as MediaUploadResponse)
      } catch {
        reject(
          new ApiError(
            xhr.status,
            'Invalid response from server',
            xhr.responseText,
          ),
        )
      }
    }

    xhr.onerror = () => rejectWith(new TypeError('Network request failed'))
    xhr.onabort = () => rejectWith(createAbortError())

    xhr.open('POST', buildApiUrl(`${API_V1_PREFIX}/media`))
    if (accessToken) {
      xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`)
    }
    xhr.send(formData)
  })
}

function buildApiUrl(path: string, query?: Record<string, QueryValue>): string {
  const url = new URL(`${currentApiBaseUrl}${path}`)
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== null && value !== undefined) {
      url.searchParams.set(key, String(value))
    }
  }
  return url.toString()
}

async function buildApiError(response: Response): Promise<ApiError> {
  const detail = await readErrorDetail(response)
  return new ApiError(response.status, detailToMessage(detail), detail)
}

async function readErrorDetail(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) {
    return response.statusText
  }

  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function detailToMessage(detail: unknown): string {
  if (detail && typeof detail === 'object' && 'message' in detail && typeof detail.message === 'string') return detail.message
  if (typeof detail === 'string') {
    return detail
  }
  if (detail && typeof detail === 'object' && 'detail' in detail) {
    return detailToMessage((detail as { detail: unknown }).detail)
  }
  if (Array.isArray(detail)) {
    return detail.map(detailToMessage).join('; ')
  }
  if (detail && typeof detail === 'object' && 'msg' in detail) {
    const message = (detail as { msg: unknown }).msg
    if (typeof message === 'string') {
      return message
    }
  }
  return 'Request failed'
}

function readXhrDetail(xhr: XMLHttpRequest): unknown {
  if (!xhr.responseText) {
    return xhr.statusText
  }

  try {
    return JSON.parse(xhr.responseText)
  } catch {
    return xhr.responseText
  }
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Upload aborted', 'AbortError')
  }

  const error = new Error('Upload aborted')
  error.name = 'AbortError'
  return error
}

async function requestItineraryMutation(url: string, options: ApiRequestOptions, confirm?: ConnectionDeletionConfirmation): Promise<Itinerary> {
  try {
    return await requestJson<Itinerary>(url, options)
  } catch (error) {
    const body = error instanceof ApiError ? error.detail : null
    const responseDetail = body && typeof body === 'object' && 'detail' in body ? body.detail : body
    if (error instanceof ApiError && error.status === 409 && responseDetail && typeof responseDetail === 'object' && 'code' in responseDetail && responseDetail.code === 'CONNECTION_DELETION_REQUIRED') {
      const detail = responseDetail as { connections?: ConnectionDeletionSummary[] }
      if (!confirm) throw error
      if (await confirm(detail.connections ?? [])) {
        return requestJson<Itinerary>(url, { ...options, query: { ...options.query, confirm_connection_deletion: true } })
      }
      throw new ItineraryMutationCancelledError()
    }
    throw error
  }
}

export async function previewConnection(options: { tripId: string; connectionId?: string; accessToken: string; itineraryRevision: number; payload: ItineraryConnectionReplacePayload; retryFailed?: boolean; signal?: AbortSignal }): Promise<PlanningPreview> {
  return requestJson<PlanningPreview>(`${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/itinerary/connections${options.connectionId ? '/' + encodeURIComponent(options.connectionId) : ''}/preview`, {
    method: 'POST', accessToken: options.accessToken, ifMatchRevision: options.itineraryRevision,
    json: options.payload, query: { retry_failed: options.retryFailed ?? false }, timeoutMs: 35_000, signal: options.signal,
  })
}

export async function lookupFlight(options: { tripId: string; connectionId?: string; accessToken: string; itineraryRevision: number; payload: FlightLookupPayload; signal?: AbortSignal }): Promise<FlightLookupResult> {
  return requestJson<FlightLookupResult>(`${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/itinerary/connections${options.connectionId ? '/' + encodeURIComponent(options.connectionId) : ''}/flight-lookups`, {
    method: 'POST', accessToken: options.accessToken, ifMatchRevision: options.itineraryRevision,
    json: options.payload, timeoutMs: 35_000, signal: options.signal,
  })
}


export function getTrackingJourney(options: { tripId: string; accessToken?: string | null; shareToken?: string | null }): Promise<TrackingJourney> {
  return requestJson<TrackingJourney>(`${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/tracking/journey`, options)
}

export function completeFlight(options: { tripId: string; flightId: string; accessToken: string; estimatedArrival: string; arrivalAirportPlaceId?: string }): Promise<components['schemas']['FlightCompleteResponse']> {
  return requestJson(`${API_V1_PREFIX}/trips/${encodeURIComponent(options.tripId)}/tracking/flights/${encodeURIComponent(options.flightId)}/complete`, {
    method: 'POST', accessToken: options.accessToken,
    json: { estimated_arrival: options.estimatedArrival, arrival_airport_place_id: options.arrivalAirportPlaceId },
  })
}
