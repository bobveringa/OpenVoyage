import { connectionWritePayload } from './trip-detail/planning-utils'
import { calculateChangedConnectionRoutes, connectionsNeedingRoutes } from './trip-detail/stop-routes'
import { ConnectionDeletionDialog } from './trip-detail/connection-deletion-dialog'
import { PlanningSessionContext } from '@/pages/trip-detail/planning-session'
import { TravelModeEditContext } from '@/pages/trip-detail/travel-mode-edit-context'
import type { ModeBadgeEdit } from '@/pages/trip-detail/trip-map-mode-badges'
import type { TravelMode } from '@/api/client'
import type { AirportTransferRequest, AirportTransferSide } from '@/pages/trip-detail/airport-transfers'
import { useMediaUpload } from '@/hooks/use-media-upload'
import type * as L from 'leaflet'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { EmptyState, LoadingState } from '@/components/ui/empty-state'
import {
  addTripMember,
  addTripViewer,
  ApiError,
  ItineraryMutationCancelledError,
  createItineraryStop,
  createPost,
  createTripShareLink,
  deleteTripShareLink,
  deletePost,
  deleteTrip,
  deleteItineraryStop,
  createItineraryConnection,
  deleteItineraryConnection,
  getErrorMessage,
  getItinerary,
  getRouteOverview,
  getPost,
  listGpsPostCandidates,
  getPostTimeline,
  updateSessionTravelModes,
  getTrackingJourney,
  getTrip,
  listTripMembers,
  listTripShareLinks,
  listTripViewers,
  publishPost,
  refreshItineraryConnectionRoute,
  removeTripMember,
  removeTripViewer,
  replaceItineraryConnection,
  reverseGeocodePlaces,
  revokeTripShareLink,
  restoreTripShareLink,
  updateTripShareLink,
  updateItineraryStop,
  updatePost,
  updateTrip,
  updateTripMember,
  unpublishPost,
  type CurrentUser,
  type GpsPostCandidate,
  type Itinerary,
  type RouteOverview,
  type ConnectionDeletionSummary,
  type ItineraryStopCreatePayload,
  type ItineraryStopUpdatePayload,
  type StayCreatePayload,
  type StayUpdatePayload,
  type StopNotes,
  createStay,
  deleteStay,
  updateStay,
  type ItineraryConnectionReplacePayload,
  type Post,
  type PostSocialSummary,
  type PostCreatePayload,
  type PostTimelineEntry,
  type PostTimelineOpeningRoute,
  type PostTimelineRoute,
  type PostUpdatePayload,
  type Trip,
  type TripMember,
  type TripShareLink,
  type TripShareLinkCreateResponse,
  type TripUpdatePayload,
  type TripViewer,
} from '@/api/client'
import type { AuthStatus } from '@/auth/auth-context'
import { formatPostTime } from '@/lib/date-time'
import { isTripOngoing } from '@/lib/dates'
import { cn } from '@/lib/utils'
import { usePublicSetting } from '@/settings/public-settings'
import { useMediaQuery } from '@/pages/trip-detail/use-media-query'
import {
  TripManagementDialog,
} from '@/pages/trip-detail/management-ui'
import { toPostOccurredAtValue } from '@/pages/trip-detail/post-form-utils'
import {
  MobileMapPointPicker,
  MobileModeSwitch,
  TripModeDock,
  TripSidebar,
} from '@/pages/trip-detail/trip-sidebar'
import {
  createDraftMapPointLocation,
  getPlaceNameLabel,
} from '@/pages/trip-detail/planning-utils'
import {
  formatDateTimeLabel,
  getUserDisplayName,
  getUserSubtitle,
} from '@/pages/trip-detail/management-utils'
import {
  getMapFocusedPostId,
  getUpcomingStops,
} from '@/pages/trip-detail/trip-selectors'
import {
  getLatestPublishedAt,
  getNewPostIds,
  readTripProgress,
  updateLastViewedPost,
  writeTripProgress,
} from '@/pages/trip-detail/trip-progress-storage'
import type { StopUpdate } from '@/pages/trip-detail/stop-card'
import type { StayPin } from '@/pages/trip-detail/trip-map'
import { markerRangeError, sameMarkerPoint } from '@/pages/trip-detail/stop-marker-utils'
import type {
  ShareLinkViewModel,
  TripViewModel,
  TripMemberViewModel,
  TripRole,
  TripViewerViewModel,
  PostMedia,
  Stop,
  Connection,
  TravelPost,
  TravelPostRoute,
  TripTrackingGeometry,
} from '@/pages/trip-detail/models'
import type {
  CreateStopDraft,
  DraftPostLocation,
  MapPointTarget,
  PostScrollRequest,
  PostSubmitDraft,
  ShareLinkCreateDraft,
  ConnectionEditDraft,
  TripSettingsDraft,
  UserLookupDraft,
} from '@/pages/trip-detail/page-types'
import { EMPTY_TRACKING_GEOMETRY } from '@/pages/trip-detail/models'
import { retainTravelMedia } from '@/pages/trip-detail/refresh-media'
import { toPostAuthorViewModel } from '@/pages/trip-detail/post-author'
import {
  MapWorkspace,
  type MapRouteMode,
} from '@/pages/trip-detail/trip-map'
import {
  getGeoJsonLineStringCoordinates,
} from '@/pages/trip-detail/route-geometry'
import {
  areTripDetailUrlStatesEqual,
  getDefaultTripMode,
  hasTripModeInUrl,
  normalizeTripDetailUrlState,
  readTripDetailUrlState,
  writeTripDetailUrlState,
  type PlanningView,
  type TravelingView,
  type TripDetailUrlState,
  type TripDetailHistoryAction,
  type TripDialog,
  type TripManagementSection,
  type TripMode,
} from '@/pages/trip-detail/url-state'

type TripDetailPageProps = {
  accessToken: string | null
  authStatus: AuthStatus
  currentUser: CurrentUser | null
  tripId: string
}

type TripDetailLoadState =
  | { error: null; status: 'idle' | 'loading' | 'success' }
  | { error: string; status: 'error' }

type PostConflictState = {
  canRetry: boolean
  currentPost: TravelPost
  postId: string
}

export function TripDetailPage({
  accessToken,
  authStatus,
  currentUser,
  tripId,
}: TripDetailPageProps) {
  const immichEnabled = usePublicSetting('immich.enabled') === true
  const isDesktopLayout = useMediaQuery('(min-width: 64rem)')
  const shouldUseMobileMapPicker = !isDesktopLayout
  const initialCanUseMemberUi = authStatus === 'loading' || authStatus === 'authenticated'
  const initialUrlState = readTripDetailUrlState({
    canEditTravelPosts: initialCanUseMemberUi,
    canOpenManagementDialogs: initialCanUseMemberUi,
    canSwitchModes: initialCanUseMemberUi,
    travelPosts: [],
  })
  const [mode, setMode] = useState<TripMode>(initialUrlState.mode)
  const [planningView, setPlanningView] = useState<PlanningView>(
    initialUrlState.planningView,
  )
  const [openStopId, setOpenStopId] = useState<string | null>(initialUrlState.openStopId)
  const [trip, setTrip] = useState<TripViewModel>(() => createLoadingTrip(tripId))
  const [loadState, setLoadState] = useState<TripDetailLoadState>(
    { error: null, status: 'loading' },
  )
  const [itineraryRevision, setItineraryRevision] = useState(0)
  const [routeOverview, setRouteOverview] = useState<RouteOverview>({ trip_id: tripId ?? '', stops: [], connections: [] })
  const [planningLoadKey, setPlanningLoadKey] = useState<string | null>(null)
  const loadedItineraryRef = useRef<Itinerary | null>(null)
  const [mutationError, setMutationError] = useState<string | null>(null)
  const [connectionDeletionConnections, setConnectionDeletionSummarys] = useState<ConnectionDeletionSummary[] | null>(null)
  const connectionDeletionResolver = useRef<((confirmed: boolean) => void) | null>(null)
  const confirmConnectionDeletion = useCallback((connections: ConnectionDeletionSummary[]) => new Promise<boolean>((resolve) => {
    connectionDeletionResolver.current = resolve
    setConnectionDeletionSummarys(connections)
  }), [])
  const finishConnectionDeletion = useCallback((confirmed: boolean) => {
    connectionDeletionResolver.current?.(confirmed)
    connectionDeletionResolver.current = null
    setConnectionDeletionSummarys(null)
  }, [])
  const cancelConnectionDeletion = useCallback(() => finishConnectionDeletion(false), [finishConnectionDeletion])
  useEffect(() => () => { connectionDeletionResolver.current?.(false) }, [])
  const [postConflict, setPostConflict] = useState<PostConflictState | null>(
    null,
  )
  const [pendingAction, setPendingAction] = useState<string | null>(null)
  const [tripMembers, setTripMembers] = useState<readonly TripMemberViewModel[]>([])
  const [tripViewers, setTripViewers] = useState<readonly TripViewerViewModel[]>([])
  const [tripShareLinks, setTripShareLinks] =
    useState<readonly ShareLinkViewModel[]>([])
  const [plannedStops, setPlannedStops] = useState<readonly Stop[]>([])
  const [planningPanelHost, setPlanningPanelHost] = useState<HTMLDivElement | null>(null)
  const [stopCardHost, setStopCardHost] = useState<HTMLDivElement | null>(null)
  const [planningPanelOpen, setPlanningPanelOpen] = useState(false)
  const [airportTransferRequest, setAirportTransferRequest] = useState<AirportTransferRequest | null>(null)
  const handleAirportTransferSelect = useCallback((connectionId: string, side: AirportTransferSide) => {
    setAirportTransferRequest((previous) => ({ connectionId, side, sequence: (previous?.sequence ?? 0) + 1 }))
  }, [])
  const [planningPreview, setPlanningPreview] = useState<Connection | null>(null)
  const [connections, setConnections] = useState<readonly Connection[]>([])
  const [travelPosts, setTravelPosts] = useState<readonly TravelPost[]>([])
  const timelineMediaRef = useRef<{ scope: string; posts: readonly TravelPost[] } | null>(null)
  const [trackingGeometry, setTrackingGeometry] = useState<TripTrackingGeometry>(
    EMPTY_TRACKING_GEOMETRY,
  )
  const [gpsPostCandidates, setGpsPostCandidates] = useState<
    readonly GpsPostCandidate[]
  >([])
  const [selectedGpsPostCandidate, setSelectedGpsPostCandidate] =
    useState<GpsPostCandidate | null>(null)
  const [travelingView, setTravelingView] = useState<TravelingView>(
    initialUrlState.travelingView,
  )
  const [editingPostId, setEditingPostId] = useState<string | null>(
    initialUrlState.editingPostId,
  )
  const [focusedPostId, setFocusedPostId] = useState<string | null>(null)
  const [postScrollRequest, setPostScrollRequest] =
    useState<PostScrollRequest | null>(null)
  const [newPostIds, setNewPostIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  )
  const [activeDialog, setActiveDialog] = useState<TripDialog | null>(
    initialUrlState.activeDialog,
  )
  const [managementSection, setManagementSection] =
    useState<TripManagementSection>(initialUrlState.managementSection)
  const [mapPointTarget, setMapPointTarget] = useState<MapPointTarget | null>(
    null,
  )
  const [mobileMapPickerTarget, setMobileMapPickerTarget] =
    useState<MapPointTarget | null>(null)
  const [draftPostLocation, setDraftPostLocation] =
    useState<DraftPostLocation | null>(null)
  const [draftStopLocation, setDraftStopLocation] =
    useState<DraftPostLocation | null>(null)
  const [draftStayLocation, setDraftStayLocation] = useState<DraftPostLocation | null>(null)
  const [draftStopMarkerLocation, setDraftStopMarkerLocation] = useState<DraftPostLocation | null>(null)
  const [stayPinName, setStayPinName] = useState<string | null>(null)
  const [hoveredStayId, setHoveredStayId] = useState<string | null>(null)
  const [hoveredStopId, setHoveredStopId] = useState<string | null>(null)
  const [draftConnectionLocation, setDraftConnectionLocation] =
    useState<DraftPostLocation | null>(null)
  const urlStateRef = useRef<TripDetailUrlState>(initialUrlState)
  // Which trip the rendered content belongs to, so a reload of the trip
  // already on screen can keep showing it instead of blanking out.
  const loadedTripIdRef = useRef<string | null>(null)
  const progressInitializedKeyRef = useRef<string | null>(null)
  const shareToken = useMemo(() => readShareTokenFromUrl(), [])
  const currentUserId = currentUser?.id ?? null
  const isTripCurrentlyOngoing = isTripOngoing({
    end_date: trip.endDate || null,
    start_date: trip.startDate,
  })
  const defaultTripMode = getDefaultTripMode({
    end_date: trip.endDate || null,
    start_date: trip.startDate,
  })
  const currentTripMembership = useMemo(() => {
    if (!currentUserId) {
      return null
    }

    return (
      tripMembers.find((member) => member.userId === currentUserId) ?? null
    )
  }, [currentUserId, tripMembers])
  const canMutate = currentTripMembership !== null
  const canManageTrip = currentTripMembership?.role === 'OWNER'
  const canSwitchModes = canMutate
  const isMutating = pendingAction !== null
  const { uploadMedia, mediaStatus } = useMediaUpload(`${tripId}:${activeDialog}:${managementSection}`)

  const applyItinerary = useCallback((itinerary: Itinerary) => {
    setItineraryRevision(itinerary.itinerary_revision)
    setPlannedStops(itinerary.stops)
    setConnections(itinerary.connections)
  }, [])

  const loadTripManagement = useCallback(
    async (options: { isCurrent: () => boolean }) => {
      if (!tripId || !accessToken) {
        setTripViewers([])
        setTripShareLinks([])
        return
      }

      const [viewers, shareLinks] = await Promise.all([
        listTripViewers({ accessToken, tripId }),
        listTripShareLinks({ accessToken, tripId }),
      ])

      if (!options.isCurrent()) {
        return
      }

      setTripViewers(viewers.map(toTripViewerViewModel))
      setTripShareLinks(shareLinks.map(toShareLinkViewModel))
    },
    [accessToken, tripId],
  )

  const fetchTravelTimeline = useCallback(async () => {
    if (!tripId) {
      return { posts: [], trackingGeometry: EMPTY_TRACKING_GEOMETRY }
    }

    const [timeline, journey] = await Promise.all([getPostTimeline({
      accessToken,
      shareToken,
      status: accessToken ? 'all' : 'published',
      tripId,
    }), getTrackingJourney({ tripId, accessToken, shareToken }).catch(() => undefined)])

    const scope = JSON.stringify([tripId, currentUserId, Boolean(accessToken), shareToken])
    const posts = retainTravelMedia(
      timelineMediaRef.current?.scope === scope ? timelineMediaRef.current.posts : [],
      timeline.entries.map(toTravelTimelinePostViewModel),
    )
    timelineMediaRef.current = { scope, posts }
    return {
      posts,
      trackingGeometry: {
        openingRoute: toTravelPostRouteViewModel(timeline.opening_route),
        flightJourneys: timeline.flight_journeys,
        journey,
      },
    }
  }, [accessToken, currentUserId, shareToken, tripId])

  const fetchGpsPostCandidates = useCallback(async () => {
    if (!tripId || !accessToken) {
      return []
    }

    // This request intentionally fails closed for viewers and roles that
    // cannot create posts: individual GPS timestamps never reach their map.
    try {
      return await listGpsPostCandidates({ accessToken, tripId })
    } catch {
      return []
    }
  }, [accessToken, tripId])

  useEffect(() => {
    if (!tripId || authStatus === 'loading' || loadState.status !== 'success') return
    let current = true
    let pending = false
    const refresh = async () => {
      if (!current || pending || document.visibilityState !== 'visible') return
      pending = true
      try {
        const timeline = await fetchTravelTimeline()
        if (current) { setTravelPosts(timeline.posts); setTrackingGeometry(timeline.trackingGeometry) }
      } catch { /* Keep the displayed route through temporary outages. */ }
      finally { pending = false }
    }
    const timer = window.setInterval(() => { void refresh() }, 60_000)
    const wake = () => { void refresh() }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('focus', wake)
    return () => { current = false; clearInterval(timer); document.removeEventListener('visibilitychange', wake); window.removeEventListener('focus', wake) }
  }, [tripId, authStatus, fetchTravelTimeline, isTripCurrentlyOngoing, loadState.status])

  const loadTripDetail = useCallback(
    async (options: { isCurrent: () => boolean }) => {
      if (!tripId) {
        return
      }

      // Re-running this for the same trip (a background refresh, a session
      // token rotation) must not drop back to the full-page spinner: that
      // read as the whole screen flashing. Only an empty or different trip
      // has nothing worth keeping on screen while the request is in flight.
      if (loadedTripIdRef.current !== tripId) {
        setLoadState({ error: null, status: 'loading' })
      }
      setMutationError(null)
      setPostConflict(null)

      try {
        const [
          loadedTrip,
          loadedOverview,
          loadedTimeline,
          loadedMembers,
          loadedGpsPostCandidates,
        ] =
          await Promise.all([
            getTrip({ accessToken, shareToken, tripId }),
            getRouteOverview({ accessToken, shareToken, tripId }),
            fetchTravelTimeline(),
            listTripMembers({ accessToken, shareToken, tripId }),
            fetchGpsPostCandidates(),
          ])
        const { posts: loadedPosts, trackingGeometry: loadedTrackingGeometry } =
          loadedTimeline

        if (!options.isCurrent()) {
          return
        }

        const loadedTripMembers = loadedMembers.map(toTripMemberViewModel)
        const loadedCurrentMembership =
          currentUserId === null
            ? null
            : loadedTripMembers.find(
                (member) => member.userId === currentUserId,
              ) ?? null

        const progressKey = {
          tripId,
          userId: currentUserId,
        }
        const progressInitializationKey = `${currentUserId ?? 'visitor'}:${tripId}`
        if (progressInitializedKeyRef.current !== progressInitializationKey) {
          // The opening tab depends on the trip's dates, so it can only be
          // settled here. It goes first because restoring the scroll position
          // below only applies to the travel tab.
          if (!hasTripModeInUrl()) {
            const openingMode = loadedCurrentMembership
              ? getDefaultTripMode(loadedTrip)
              : 'traveling'
            urlStateRef.current = { ...urlStateRef.current, mode: openingMode }
            setMode(openingMode)
          }

          const previousProgress = readTripProgress(progressKey)
          const loadedNewPostIds = getNewPostIds(
            loadedPosts,
            previousProgress,
          )
          const visibleLastViewedPostId = loadedPosts.some(
            (post) => post.id === previousProgress?.lastViewedPostId,
          )
            ? previousProgress?.lastViewedPostId ?? null
            : null

          setNewPostIds(new Set(loadedNewPostIds))
          writeTripProgress(progressKey, {
            lastViewedPostId: visibleLastViewedPostId,
            seenThroughPublishedAt: getLatestPublishedAt(loadedPosts),
          })

          const restorePostId =
            loadedNewPostIds[0] ?? visibleLastViewedPostId
          if (
            restorePostId &&
            urlStateRef.current.mode === 'traveling' &&
            urlStateRef.current.travelingView === 'posts'
          ) {
            setPostScrollRequest((currentRequest) => ({
              postId: restorePostId,
              sequence: (currentRequest?.sequence ?? 0) + 1,
            }))
          }

          progressInitializedKeyRef.current = progressInitializationKey
        }

        setTrip(toTripViewModel(loadedTrip))
        setRouteOverview(loadedOverview)
        setPlanningLoadKey(null)
        setPlannedStops([])
        setConnections([])
        setItineraryRevision(0)
        setTripMembers(loadedTripMembers)
        setTravelPosts(loadedPosts)
        setTrackingGeometry(loadedTrackingGeometry)
        setGpsPostCandidates(loadedGpsPostCandidates)
        loadedTripIdRef.current = tripId
        setLoadState({ error: null, status: 'success' })

        if (accessToken && loadedCurrentMembership?.role === 'OWNER') {
          void loadTripManagement(options).catch((managementError) => {
            if (options.isCurrent()) {
              setMutationError(getErrorMessage(managementError))
            }
          })
        } else {
          setTripViewers([])
          setTripShareLinks([])
        }
      } catch (loadError) {
        if (!options.isCurrent()) {
          return
        }

        loadedTripIdRef.current = null
        setLoadState({
          error: getErrorMessage(loadError),
          status: 'error',
        })
      }
    },
    [
      accessToken,
      currentUserId,
      fetchGpsPostCandidates,
      fetchTravelTimeline,
      loadTripManagement,
      shareToken,
      tripId,
    ],
  )

  useEffect(() => {
    if (authStatus === 'loading') {
      return undefined
    }

    let isCurrent = true
    void loadTripDetail({
      isCurrent: () => isCurrent,
    })

    return () => {
      isCurrent = false
    }
  }, [authStatus, loadTripDetail])

  // Travel only needs the public map projection, even for participants.
  // Load private planning data when an authorized participant opens planning.
  useEffect(() => {
    if (!tripId || !accessToken || !canMutate || mode !== 'planning' || loadState.status !== 'success') return
    const key = `${tripId}:${currentUserId}`
    if (planningLoadKey === key) return
    let current = true
    void getItinerary({ tripId, accessToken }).then((itinerary) => {
      if (!current) return
      applyItinerary(itinerary)
      loadedItineraryRef.current = itinerary
      setPlanningLoadKey(key)
    }).catch((error) => {
      if (current) setMutationError(getErrorMessage(error))
    })
    return () => { current = false }
  }, [tripId, accessToken, currentUserId, canMutate, mode, loadState.status, planningLoadKey, applyItinerary])

  // Every successful planning mutation advances the revision. Refresh the
  // projection so switching back to travel reflects the saved route.
  useEffect(() => {
    if (!tripId || !accessToken || !canMutate || itineraryRevision === 0) return
    let current = true
    void getRouteOverview({ tripId, accessToken }).then((overview) => {
      if (current) setRouteOverview(overview)
    }).catch((error) => {
      if (current) setMutationError(getErrorMessage(error))
    })
    return () => { current = false }
  }, [tripId, accessToken, canMutate, itineraryRevision])

  const runMutation = useCallback(
    async (label: string, action: () => Promise<void>) => {
      if (pendingAction) {
        return
      }

      setPendingAction(label)
      setMutationError(null)
      try {
        await action()
      } catch (mutationFailure) {
        if (mutationFailure instanceof ItineraryMutationCancelledError) return
        setMutationError(getErrorMessage(mutationFailure))
      } finally {
        setPendingAction(null)
      }
    },
    [pendingAction],
  )

  // Road legs left without a route (for example after a stay or a route rule
  // moved their ends) are calculated once when planning opens, as after an edit.
  useEffect(() => {
    const itinerary = loadedItineraryRef.current
    if (!itinerary || !accessToken || pendingAction) return
    loadedItineraryRef.current = null
    if (connectionsNeedingRoutes(itinerary, []).length === 0) return
    void runMutation('Calculating routes', () => calculateChangedConnectionRoutes({
      itinerary, previousConnections: [], accessToken, onUpdate: applyItinerary,
    }))
  }, [planningLoadKey, accessToken, pendingAction, runMutation, applyItinerary])

  const applyTripDetailUrlState = useCallback(
    (nextState: TripDetailUrlState) => {
      urlStateRef.current = nextState
      setMode(nextState.mode)
      setPlanningView(nextState.planningView)
      setOpenStopId(nextState.openStopId)
      setTravelingView(nextState.travelingView)
      setEditingPostId(nextState.editingPostId)
      setActiveDialog(nextState.activeDialog)
      setManagementSection(nextState.managementSection)
      setMapPointTarget(null)
      setMobileMapPickerTarget(null)

      if (
        nextState.mode === 'traveling' &&
        nextState.travelingView === 'edit-post' &&
        nextState.editingPostId
      ) {
        setFocusedPostId(
          getMapFocusedPostId(nextState.editingPostId, travelPosts),
        )
        return
      }

      if (
        nextState.mode !== 'traveling' ||
        nextState.travelingView === 'create-post'
      ) {
        setFocusedPostId(null)
      }
    },
    [travelPosts],
  )

  const navigateTripDetailUrlState = useCallback(
    (
      updates: Partial<TripDetailUrlState>,
      historyAction: TripDetailHistoryAction = 'push',
    ) => {
      const nextState = normalizeTripDetailUrlState(
        {
          ...urlStateRef.current,
          ...updates,
        },
        {
          canEditTravelPosts: canMutate,
          canOpenManagementDialogs: canMutate,
          canSwitchModes,
          travelPosts,
        },
      )

      applyTripDetailUrlState(nextState)
      writeTripDetailUrlState(nextState, historyAction)
    },
    [
      applyTripDetailUrlState,
      canMutate,
      canSwitchModes,
      travelPosts,
    ],
  )

  const [gpsStretch, setGpsStretch] = useState<{
    sessionId: string; afterSampleId: string; toSampleId: string; request: number
  } | null>(null)
  const refreshTracking = useCallback(async () => {
    const [{ posts, trackingGeometry }, candidates] = await Promise.all([
      fetchTravelTimeline(),
      fetchGpsPostCandidates(),
    ])
    setTravelPosts(posts)
    setTrackingGeometry(trackingGeometry)
    setGpsPostCandidates(candidates)
  }, [fetchTravelTimeline, fetchGpsPostCandidates])

  const openManagement = useCallback((section: TripManagementSection) => {
    // GPS and Immich albums are available to contributors. The other sections
    // are owner-only, including the live-sharing switch shown inside GPS.
    if (section === 'gps' || section === 'albums' ? !canMutate : !canManageTrip) {
      return
    }

    setMutationError(null)
    navigateTripDetailUrlState({
      activeDialog: 'management',
      managementSection: section,
    })
  }, [canManageTrip, canMutate, navigateTripDetailUrlState])

  const closeDialog = useCallback(() => {
    navigateTripDetailUrlState({ activeDialog: null }, 'replace')
  }, [navigateTripDetailUrlState])

  function handleTripSettingsSave(draft: TripSettingsDraft) {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to update trip settings.')
      return
    }

    void runMutation('Saving trip settings', async () => {
      const mediaId = draft.coverFile
        ? await uploadMedia(draft.coverFile, accessToken)
        : undefined
      const updatedTrip = await updateTrip({
        accessToken,
        payload: toTripUpdatePayload(draft, mediaId),
        tripId,
      })
      setTrip(toTripViewModel(updatedTrip))
      closeDialog()
    })
  }

  function handleTripDelete() {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to delete this trip.')
      return
    }

    void runMutation('Deleting trip', async () => {
      await deleteTrip({ accessToken, tripId })
      window.location.assign(
        currentUser?.profile?.username
          ? `/users/${encodeURIComponent(currentUser.profile.username)}`
          : '/',
      )
    })
  }

  function handleShareLinkCreate(draft: ShareLinkCreateDraft) {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to create share links.')
      return
    }

    void runMutation('Creating share link', async () => {
      const shareLink = await createTripShareLink({
        accessToken,
        payload: {
          display_name: draft.displayName,
          display_name_locked: draft.displayNameLocked,
          expires_at: draft.expiresAt
            ? toPostOccurredAtValue(draft.expiresAt)
            : null,
          interactions_enabled: draft.interactionsEnabled,
          label: draft.label,
        },
        tripId,
      })
      setTripShareLinks((currentLinks) => [
        toShareLinkViewModel(shareLink),
        ...currentLinks,
      ])
    })
  }

  function handleShareLinkRevoke(
    link: ShareLinkViewModel,
    onSuccess: () => void,
  ) {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to revoke share links.')
      return
    }

    void runMutation('Revoking share link', async () => {
      const updated = await revokeTripShareLink({
        accessToken,
        shareLinkId: link.id,
        tripId,
      })
      setTripShareLinks((links) =>
        links.map((item) =>
          item.id === link.id ? toShareLinkViewModel(updated) : item,
        ),
      )
      onSuccess()
    })
  }

  function handleShareLinkRestore(
    link: ShareLinkViewModel,
    onSuccess: () => void,
  ) {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to restore share links.')
      return
    }

    void runMutation('Restoring share link', async () => {
      const updated = await restoreTripShareLink({
        accessToken,
        shareLinkId: link.id,
        tripId,
      })
      setTripShareLinks((links) =>
        links.map((item) =>
          item.id === link.id ? toShareLinkViewModel(updated) : item,
        ),
      )
      onSuccess()
    })
  }

  function handleShareLinkDelete(
    link: ShareLinkViewModel,
    onSuccess: () => void,
  ) {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to delete share links.')
      return
    }

    void runMutation('Deleting share link permanently', async () => {
      try {
        await deleteTripShareLink({
          accessToken,
          shareLinkId: link.id,
          tripId,
        })
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          const links = await listTripShareLinks({ accessToken, tripId })
          setTripShareLinks(links.map(toShareLinkViewModel))
        }
        throw error
      }
      setTripShareLinks((links) =>
        links.filter((item) => item.id !== link.id),
      )
      onSuccess()
    })
  }

  function handleShareLinkUpdate(link: ShareLinkViewModel) {
    if (!tripId || !accessToken) return
    void runMutation('Updating share link', async () => {
      const updated = await updateTripShareLink({
        accessToken,
        payload: {
          display_name: link.displayName,
          display_name_locked: link.displayNameLocked,
          expires_at: link.expiresAt
            ? toPostOccurredAtValue(link.expiresAt)
            : null,
          interactions_enabled: link.interactionsEnabled,
        },
        shareLinkId: link.id,
        tripId,
      })
      setTripShareLinks((links) => links.map((item) =>
        item.id === link.id ? toShareLinkViewModel(updated) : item,
      ))
    })
  }

  function handleViewerAdd(draft: UserLookupDraft) {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to add viewers.')
      return
    }

    void runMutation('Adding viewer', async () => {
      const viewer = await addTripViewer({
        accessToken,
        payload: { user_id: draft.user.id },
        tripId,
      })
      setTripViewers((currentViewers) =>
        upsertById(currentViewers, toTripViewerViewModel(viewer)),
      )
    })
  }

  function handleViewerRemove(viewer: TripViewerViewModel) {
    const userId = viewer.userId
    if (!tripId || !accessToken || !userId) {
      setMutationError('Sign in to remove viewers.')
      return
    }

    void runMutation('Removing viewer', async () => {
      await removeTripViewer({
        accessToken,
        tripId,
        userId,
      })
      setTripViewers((currentViewers) =>
        currentViewers.filter((currentViewer) => currentViewer.id !== viewer.id),
      )
    })
  }

  function handleMemberAdd(draft: UserLookupDraft) {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to add members.')
      return
    }

    void runMutation('Adding member', async () => {
      const member = await addTripMember({
        accessToken,
        payload: {
          role: draft.role ?? 'MEMBER',
          user_id: draft.user.id,
        },
        tripId,
      })
      setTripMembers((currentMembers) =>
        upsertById(currentMembers, toTripMemberViewModel(member)),
      )
    })
  }

  function handleMemberRoleChange(member: TripMemberViewModel, role: TripRole) {
    const userId = member.userId
    if (!tripId || !accessToken || !userId) {
      setMutationError('Sign in to update members.')
      return
    }

    void runMutation('Updating member role', async () => {
      const updatedMember = await updateTripMember({
        accessToken,
        payload: { role },
        tripId,
        userId,
      })
      setTripMembers((currentMembers) =>
        upsertById(currentMembers, toTripMemberViewModel(updatedMember)),
      )
    })
  }

  function handleMemberRemove(member: TripMemberViewModel) {
    const userId = member.userId
    if (!tripId || !accessToken || !userId) {
      setMutationError('Sign in to remove members.')
      return
    }

    void runMutation('Removing member', async () => {
      await removeTripMember({
        accessToken,
        tripId,
        userId,
      })
      setTripMembers((currentMembers) =>
        currentMembers.filter((currentMember) => currentMember.id !== member.id),
      )
    })
  }

  async function applyStopMutation(itinerary: Itinerary, action: string) {
    applyItinerary(itinerary)
    if (!accessToken) return
    setPendingAction('Calculating routes')
    try {
      await calculateChangedConnectionRoutes({ itinerary, previousConnections: connections, accessToken, onUpdate: applyItinerary })
    } catch (error) {
      setMutationError(`${action}, but routes could not be calculated: ${getErrorMessage(error)}`)
    }
  }

  function handleStopUpdate(stopId: string, update: StopUpdate) {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to update itinerary stops.')
      return
    }

    const stop = plannedStops.find((item) => item.id === stopId)
    if (!stop) return
    // Send only what changed: each date field moves the later stops along.
    const payload: ItineraryStopUpdatePayload = {}
    if (update.title !== undefined && update.title !== stop.title) payload.title = update.title
    if (update.planned_start_date !== undefined && update.planned_start_date !== stop.planned_start_date) {
      payload.planned_start_date = update.planned_start_date
    }
    if (update.planned_nights !== undefined && update.planned_nights !== stop.planned_nights) {
      payload.planned_nights = Math.max(0, update.planned_nights)
    }
    if (update.placement !== undefined) {
      const index = plannedStops.indexOf(stop)
      const currentAfter = index > 0 ? plannedStops[index - 1]!.id : null
      if (update.placement.after_stop_id !== currentAfter && update.placement.after_stop_id !== stopId) {
        payload.placement = update.placement
      }
    }
    if (update.marker !== undefined) payload.marker = update.marker
    if (Object.keys(payload).length === 0) return

    void runMutation('Saving stop', async () => {
      const itinerary = await updateItineraryStop({
        onConfirmConnectionDeletion: confirmConnectionDeletion,
        accessToken,
        itineraryRevision,
        payload,
        stopId,
        tripId,
      })
      await applyStopMutation(itinerary, 'Stop saved')
    })
  }

  // The open stop is part of the address: opening adds a history entry, so
  // Back closes the card; switching stops or closing replaces it.
  const handleOpenStop = useCallback((stopId: string) => {
    navigateTripDetailUrlState({ openStopId: stopId }, urlStateRef.current.openStopId ? 'replace' : 'push')
  }, [navigateTripDetailUrlState])
  const handleCloseStop = useCallback(() => {
    navigateTripDetailUrlState({ openStopId: null }, 'replace')
  }, [navigateTripDetailUrlState])
  useEffect(() => {
    if (openStopId && planningLoadKey === `${tripId}:${currentUserId}` && !plannedStops.some((stop) => stop.id === openStopId)) {
      handleCloseStop()
    }
  }, [openStopId, plannedStops, planningLoadKey, tripId, currentUserId, handleCloseStop])

  // Stays work like stops: each change needs the revision and returns the
  // whole itinerary. A booked stay can move a route's end, so the routes it
  // touches are recalculated like after a stop change.
  function runStayMutation(label: string, call: (token: string, id: string) => Promise<Itinerary>) {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to plan stays.')
      return
    }
    const [token, id] = [accessToken, tripId]
    void runMutation(label, async () => applyStopMutation(await call(token, id), 'Stay saved'))
  }
  function handleStayCreate(payload: StayCreatePayload) {
    runStayMutation('Adding stay', (token, id) => createStay({ accessToken: token, itineraryRevision, payload, tripId: id }))
  }
  function handleStayUpdate(stayId: string, payload: StayUpdatePayload) {
    runStayMutation('Saving stay', (token, id) => updateStay({ accessToken: token, itineraryRevision, payload, stayId, tripId: id }))
  }
  function handleStayDelete(stayId: string) {
    runStayMutation('Removing stay', (token, id) => deleteStay({ accessToken: token, itineraryRevision, stayId, tripId: id }))
  }
  function handleMoveTripEnd(endDate: string) {
    if (!canManageTrip || !tripId || !accessToken) return
    const [token, id] = [accessToken, tripId]
    void runMutation('Moving trip end', async () => {
      setTrip(toTripViewModel(await updateTrip({ accessToken: token, payload: { end_date: endDate }, tripId: id })))
    })
  }

  // Notes save on their own route and never change the itinerary revision.
  const handleStopNotesSaved = useCallback((stopId: string, notes: StopNotes) => {
    setPlannedStops((stops) => stops.map((stop) => stop.id === stopId
      ? { ...stop, notes: notes.notes, notes_updated_at: notes.notes_updated_at }
      : stop))
  }, [])

  function handleConnectionCreate(payload: ItineraryConnectionReplacePayload) {
    if (!tripId || !accessToken) return
    void runMutation('Adding connection', async () => {
      const result = await createItineraryConnection({ tripId, accessToken, itineraryRevision, payload })
      setConnections((connections) => result.connection.connection_type === 'DEPARTURE' ? [result.connection, ...connections] : [...connections, result.connection])
      if (result.itineraryRevision !== null) setItineraryRevision(result.itineraryRevision)
    })
  }

  function handleConnectionDelete(connectionId: string) {
    if (!tripId || !accessToken) return
    void runMutation('Removing connection', async () => {
      applyItinerary(await deleteItineraryConnection({ tripId, connectionId, accessToken, itineraryRevision, confirmConnectionDeletion: true }))
    })
  }

  function handleConnectionSave(connectionId: string, draft: ConnectionEditDraft) {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to update connections.')
      return
    }

    void runMutation('Saving connection', async () => {
      const result = await replaceItineraryConnection({
        accessToken,
        itineraryRevision,
        connectionId,
        payload: toConnectionPayload(draft),
        tripId,
      })
      setConnections((currentConnections) =>
        currentConnections.map((connection) => (connection.id === connectionId ? result.connection : connection)),
      )
      if (result.itineraryRevision !== null) {
        setItineraryRevision(result.itineraryRevision)
      }
    })
  }

  function handleConnectionRouteRefresh(connectionId: string) {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to refresh travel routes.')
      return
    }

    void runMutation('Refreshing route', async () => {
      const result = await refreshItineraryConnectionRoute({
        accessToken,
        itineraryRevision,
        connectionId,
        tripId,
      })
      setConnections((currentConnections) =>
        currentConnections.map((connection) => (connection.id === connectionId ? result.connection : connection)),
      )
      if (result.itineraryRevision !== null) {
        setItineraryRevision(result.itineraryRevision)
      }
    })
  }

  function handleStopDelete(stopId: string) {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to delete itinerary stops.')
      return
    }

    void runMutation('Deleting stop', async () => {
      const itinerary = await deleteItineraryStop({
        onConfirmConnectionDeletion: confirmConnectionDeletion,
        accessToken,
        itineraryRevision,
        stopId,
        tripId,
      })
      await applyStopMutation(itinerary, 'Stop deleted')
    })
  }

  function handleCreateStop(draft: CreateStopDraft) {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to create itinerary stops.')
      return
    }

    void runMutation('Creating stop', async () => {
      const itinerary = await createItineraryStop({
        onConfirmConnectionDeletion: confirmConnectionDeletion,
        accessToken,
        itineraryRevision,
        payload: toCreateStopPayload(draft),
        tripId,
      })
      setDraftStopLocation(null)
      navigateTripDetailUrlState(
        {
          mode: 'planning',
          planningView: 'stops',
          travelingView: 'posts',
        },
        'replace',
      )
      await applyStopMutation(itinerary, 'Stop saved')
    })
  }

  function handlePostSubmit(postId: string | null, draft: PostSubmitDraft) {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to save travel posts.')
      return
    }

    void runMutation(postId ? 'Saving post' : 'Creating post', async () => {
      const mediaIds = getPostDraftMediaIds(draft.media)
      if (postId) {
        if (postConflict?.postId === postId && !postConflict.canRetry) {
          return
        }
        const existingPost = travelPosts.find((post) => post.id === postId)
        const revision =
          postConflict?.postId === postId
            ? postConflict.currentPost.revision
            : existingPost?.revision
        if (!existingPost || revision === undefined) {
          throw new Error('The post is no longer available. Reload the trip.')
        }

        try {
          const savedPost = await updatePost({
            accessToken,
            payload: toPostUpdatePayload(draft, mediaIds),
            postId,
            postRevision: revision,
            tripId,
          })
          if (draft.publicationAction === 'publish') {
            await publishPost({
              accessToken,
              postId,
              postRevision: savedPost.revision,
              tripId,
            })
          } else if (draft.publicationAction === 'draft') {
            await unpublishPost({
              accessToken,
              postId,
              postRevision: savedPost.revision,
              tripId,
            })
          }
        } catch (error) {
          if (error instanceof ApiError && error.status === 412) {
            await handlePostConflict(postId)
            return
          }
          throw error
        }
      } else {
        await createPost({
          accessToken,
          payload: toPostCreatePayload(draft, mediaIds),
          tripId,
        })
      }
      const { posts, trackingGeometry } = await fetchTravelTimeline()
      setTravelPosts(posts)
      setTrackingGeometry(trackingGeometry)
      setPostConflict(null)

      setDraftPostLocation(null)
      setSelectedGpsPostCandidate(null)
      navigateTripDetailUrlState(
        {
          editingPostId: null,
          mode: 'traveling',
          planningView: 'stops',
          travelingView: 'posts',
        },
        'replace',
      )
    })
  }

  function handlePostPublish(postId: string) {
    if (!tripId || !accessToken) {
      setMutationError('Sign in to publish travel posts.')
      return
    }

    void runMutation('Publishing post', async () => {
      const post = travelPosts.find((item) => item.id === postId)
      if (!post) {
        throw new Error('The post is no longer available. Reload the trip.')
      }
      try {
        await publishPost({
          accessToken,
          postId,
          postRevision: post.revision,
          tripId,
        })
      } catch (error) {
        if (error instanceof ApiError && error.status === 412) {
          await handlePostConflict(postId)
          setMutationError(
            'Another trip member changed this post. Reload the trip before publishing.',
          )
          return
        }
        throw error
      }
      const { posts, trackingGeometry } = await fetchTravelTimeline()
      setTravelPosts(posts)
      setTrackingGeometry(trackingGeometry)
    })
  }

  function handlePostDelete(postId: string) {
    const finishPostDelete = () => {
      setDraftPostLocation(null)
      setSelectedGpsPostCandidate(null)
      setMapPointTarget(null)
      setMobileMapPickerTarget(null)
      setFocusedPostId(null)
      setPostScrollRequest(null)
      navigateTripDetailUrlState(
        {
          editingPostId: null,
          mode: 'traveling',
          planningView: 'stops',
          travelingView: 'posts',
        },
        'replace',
      )
    }

    if (!tripId || !accessToken) {
      setMutationError('Sign in to delete travel posts.')
      return
    }

    void runMutation('Deleting post', async () => {
      const post = travelPosts.find((item) => item.id === postId)
      if (!post) {
        throw new Error('The post is no longer available. Reload the trip.')
      }
      try {
        await deletePost({
          accessToken,
          postId,
          postRevision: post.revision,
          tripId,
        })
      } catch (error) {
        if (error instanceof ApiError && error.status === 412) {
          await handlePostConflict(postId)
          setMutationError(
            'Another trip member changed this post. Reload the trip before deleting.',
          )
          return
        }
        throw error
      }
      const { posts, trackingGeometry } = await fetchTravelTimeline()
      setTravelPosts(posts)
      setTrackingGeometry(trackingGeometry)
      finishPostDelete()
    })
  }

  const handlePostConflict = useCallback(
    async (postId: string) => {
      if (!tripId || !accessToken) {
        return
      }

      try {
        const currentPost = await getPost({ accessToken, postId, tripId })
        const previousPost = travelPosts.find((post) => post.id === postId)
        setPostConflict({
          canRetry: false,
          currentPost: toTravelPostViewModel(
            currentPost,
            previousPost?.routeAfter ?? null,
          ),
          postId,
        })
      } catch (error) {
        setMutationError(getErrorMessage(error))
      }
    },
    [accessToken, travelPosts, tripId],
  )

  const handlePostConflictReload = useCallback(() => {
    if (!postConflict) {
      return
    }

    setTravelPosts((posts) => upsertById(posts, postConflict.currentPost))
    setPostConflict(null)
    setMutationError(null)
    navigateTripDetailUrlState(
      {
        editingPostId: null,
        mode: 'traveling',
        travelingView: 'posts',
      },
      'replace',
    )
  }, [navigateTripDetailUrlState, postConflict])

  const handlePostConflictKeep = useCallback(() => {
    setPostConflict((conflict) =>
      conflict ? { ...conflict, canRetry: true } : conflict,
    )
    setMutationError(null)
  }, [])

  const applyDraftMapPointLocation = useCallback(
    (target: MapPointTarget, coordinates: L.LatLngTuple) => {
      const selectedTarget = target
      const draftLocation = createDraftMapPointLocation(coordinates, target)

      if (target === 'post') {
        setSelectedGpsPostCandidate(null)
        setDraftPostLocation(draftLocation)
        navigateTripDetailUrlState({
          editingPostId: urlStateRef.current.editingPostId,
          mode: 'traveling',
          planningView: 'stops',
          travelingView:
            urlStateRef.current.travelingView === 'edit-post'
              ? 'edit-post'
              : 'create-post',
        })
        setMapPointTarget(selectedTarget)
      } else if (target === 'connection') {
        setDraftConnectionLocation(draftLocation)
      } else if (target === 'stop-marker') {
        setDraftStopMarkerLocation(draftLocation)
        return
      } else if (target === 'stay') {
        // A stay's pin needs no place name: its stop already has one.
        setDraftStayLocation(draftLocation)
        return
      } else {
        setDraftStopLocation(draftLocation)
      }

      void createReverseGeocodedDraftMapPointLocation(
        coordinates,
        selectedTarget,
        accessToken,
      )
        .then((resolvedLocation) => {
          if (selectedTarget === 'post') {
            setDraftPostLocation((currentLocation) =>
              hasSameCoordinates(currentLocation?.coordinates, coordinates)
                ? resolvedLocation
                : currentLocation,
            )
            return
          }

          if (selectedTarget === 'connection') {
            setDraftConnectionLocation((currentLocation) =>
              hasSameCoordinates(currentLocation?.coordinates, coordinates)
                ? resolvedLocation : currentLocation,
            )
            return
          }
          setDraftStopLocation((currentLocation) =>
            hasSameCoordinates(currentLocation?.coordinates, coordinates)
              ? resolvedLocation
              : currentLocation,
          )
        })
        .catch(() => undefined)
    },
    [accessToken, navigateTripDetailUrlState],
  )

  const handleDraftMapPointSelect = useCallback(
    (coordinates: L.LatLngTuple) => {
      if (!mapPointTarget) {
        return
      }

      applyDraftMapPointLocation(mapPointTarget, coordinates)
    },
    [applyDraftMapPointLocation, mapPointTarget],
  )

  const handleMapPointTargetChange = useCallback(
    (target: MapPointTarget | null) => {
      setMapPointTarget(target)

      if (!target) {
        setMobileMapPickerTarget(null)
        return
      }

      if (shouldUseMobileMapPicker) {
        setMobileMapPickerTarget(target)
      }
    },
    [shouldUseMobileMapPicker],
  )

  useEffect(() => {
    if (!openStopId && (mapPointTarget === 'stay' || mapPointTarget === 'stop-marker')) {
      handleMapPointTargetChange(null)
    }
  }, [openStopId, mapPointTarget, handleMapPointTargetChange])

  const markerStop = mapPointTarget === 'stop-marker' ? plannedStops.find((stop) => stop.id === openStopId) : null

  function validateStopMarkerPoint([latitude, longitude]: L.LatLngTuple) {
    return markerStop ? markerRangeError(markerStop, { latitude, longitude }) : null
  }

  function confirmStopMarkerPoint(coordinates: L.LatLngTuple) {
    if (!markerStop || pendingAction || validateStopMarkerPoint(coordinates)) return
    const marker = { latitude: coordinates[0], longitude: coordinates[1] }
    handleMapPointTargetChange(null)
    if (!sameMarkerPoint(marker, markerStop.location)) handleStopUpdate(markerStop.id, { marker })
  }

  const handleGpsPostCandidateSelect = useCallback(
    (candidate: GpsPostCandidate) => {
      const coordinates: L.LatLngTuple = [candidate.latitude, candidate.longitude]

      setFocusedPostId(null)
      applyDraftMapPointLocation('post', coordinates)
      // Location follows the ordinary map-click path. This is only the
      // timestamp seed that distinguishes a retained GPS measurement.
      setSelectedGpsPostCandidate(candidate)
    },
    [applyDraftMapPointLocation],
  )

  const handleModeChange = useCallback(
    (nextMode: TripMode) => {
      setAirportTransferRequest(null)
      setFocusedPostId(null)
      navigateTripDetailUrlState({
        activeDialog: null,
        editingPostId: null,
        mode: nextMode,
        planningView: 'stops',
        travelingView: 'posts',
      })
    },
    [navigateTripDetailUrlState],
  )

  const handlePlanningViewChange = useCallback(
    (nextView: PlanningView) => {
      navigateTripDetailUrlState(
        {
          editingPostId: null,
          mode: 'planning',
          planningView: nextView,
          travelingView: 'posts',
        },
        nextView === 'stops' ? 'replace' : 'push',
      )
    },
    [navigateTripDetailUrlState],
  )

  const handleTravelingViewChange = useCallback(
    (nextView: TravelingView) => {
      if (nextView !== 'create-post') {
        setSelectedGpsPostCandidate(null)
      } else {
        setDraftPostLocation(null)
        setSelectedGpsPostCandidate(null)
      }
      navigateTripDetailUrlState(
        {
          editingPostId: null,
          mode: 'traveling',
          planningView: 'stops',
          travelingView: nextView,
        },
        nextView === 'posts' ? 'replace' : 'push',
      )
    },
    [navigateTripDetailUrlState],
  )

  const handleEditPost = useCallback(
    (postId: string) => {
      setSelectedGpsPostCandidate(null)
      setFocusedPostId(getMapFocusedPostId(postId, travelPosts))
      navigateTripDetailUrlState({
        editingPostId: postId,
        mode: 'traveling',
        planningView: 'stops',
        travelingView: 'edit-post',
      })
    },
    [navigateTripDetailUrlState, travelPosts],
  )

  const handleFocusedPostChange = useCallback((postId: string | null) => {
    setFocusedPostId((currentPostId) =>
      currentPostId === postId ? currentPostId : postId,
    )
  }, [])

  const handleViewedPostChange = useCallback(
    (postId: string) => {
      if (!tripId) {
        return
      }

      updateLastViewedPost(
        { tripId, userId: currentUserId },
        postId,
      )
    },
    [currentUserId, tripId],
  )

  const handlePostSocialSummary = useCallback(
    (postId: string, social: PostSocialSummary) => {
      setTravelPosts((posts) =>
        posts.map((post) =>
          post.id === postId
            ? {
                ...post,
                social: {
                  canInteract: social.can_interact,
                  canLike: social.can_like,
                  commentCount: social.comment_count,
                  likeCount: social.like_count,
                  viewerHasLiked: social.viewer_has_liked,
                },
              }
            : post,
        ),
      )
    },
    [],
  )

  const handleMapPostSelect = useCallback((postId: string) => {
    setFocusedPostId(postId)
    setPostScrollRequest((currentRequest) => ({
      postId,
      sequence: (currentRequest?.sequence ?? 0) + 1,
    }))
  }, [])

  useEffect(() => {
    // URL intent must survive session and membership loading. Permissions are
    // enforced after the actual membership is known, before rendering member UI.
    if (authStatus === 'loading' || loadState.status !== 'success') return
    const currentState = {
      activeDialog,
      managementSection,
      editingPostId,
      mode,
      openStopId,
      planningView,
      travelingView,
    }
    const normalizedState = normalizeTripDetailUrlState(currentState, {
      canEditTravelPosts: canMutate,
      canOpenManagementDialogs: canMutate,
      canSwitchModes,
      travelPosts,
    })

    urlStateRef.current = normalizedState
    if (!areTripDetailUrlStatesEqual(normalizedState, currentState)) {
      applyTripDetailUrlState(normalizedState)
      writeTripDetailUrlState(normalizedState, 'replace')
    }
  }, [
    activeDialog,
    authStatus,
    applyTripDetailUrlState,
    canManageTrip,
    canMutate,
    canSwitchModes,
    loadState.status,
    editingPostId,
    mode,
    managementSection,
    openStopId,
    planningView,
    travelingView,
    travelPosts,
  ])

  useEffect(() => {
    function handlePopState() {
      applyTripDetailUrlState(
        readTripDetailUrlState(
          {
            canEditTravelPosts: canMutate,
            canOpenManagementDialogs: canMutate,
            canSwitchModes,
            travelPosts,
          },
          defaultTripMode,
        ),
      )
    }

    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [
    applyTripDetailUrlState,
    canManageTrip,
    canMutate,
    defaultTripMode,
    canSwitchModes,
    travelPosts,
  ])

  const draftMapLocations = {
    post: draftPostLocation,
    stop: draftStopLocation,
    connection: draftConnectionLocation,
    stay: draftStayLocation,
    'stop-marker': draftStopMarkerLocation,
  }
  const activeDraftMapLocation = mapPointTarget ? draftMapLocations[mapPointTarget] : null
  const mobileMapPickerLocation = mobileMapPickerTarget ? draftMapLocations[mobileMapPickerTarget] : null
  const visibleMode: TripMode = canSwitchModes ? mode : 'traveling'
  const upcomingStops = getUpcomingStops(routeOverview.stops)
  const mapRouteMode: MapRouteMode =
    visibleMode === 'traveling' ? 'travel-timeline' : 'itinerary'
  const visibleStops =
    visibleMode === 'traveling' ? upcomingStops : plannedStops
  const planningStayPins = visibleMode === 'planning' ? getStayPins(plannedStops, openStopId, hoveredStayId) : []
  const markerPointError = markerStop && draftStopMarkerLocation
    ? validateStopMarkerPoint(draftStopMarkerLocation.coordinates) : null
  const mobileMapPickerStops =
    mobileMapPickerTarget === 'post' ? upcomingStops : plannedStops
  const mobileMapPickerRouteMode: MapRouteMode =
    mobileMapPickerTarget === 'post' ? 'travel-timeline' : 'itinerary'

  useEffect(() => {
    if (!shouldUseMobileMapPicker) {
      setMobileMapPickerTarget(null)
    } else if (mapPointTarget === 'stop-marker') {
      setMobileMapPickerTarget('stop-marker')
    }
  }, [mapPointTarget, shouldUseMobileMapPicker])

  useEffect(() => {
    if (visibleMode !== 'traveling') {
      setFocusedPostId(null)
    }
  }, [visibleMode])

  if (authStatus === 'loading') {
    return <LoadingState label="Checking session" />
  }

  if (loadState.status === 'loading') {
    return <LoadingState label="Loading trip" />
  }

  if (loadState.status === 'error') {
    return (
      <div className="py-8 sm:py-10">
        <EmptyState
          description={loadState.error}
          title="Unable to load trip"
        />
      </div>
    )
  }

  const travelModeEditing = canMutate && accessToken && tripId ? {
    changeTravelMode: async (edit: ModeBadgeEdit, travelMode: TravelMode | null) => {
      await updateSessionTravelModes({
        accessToken,
        tripId,
        sessionId: edit.sessionId,
        afterSampleId: edit.afterSampleId,
        toSampleId: edit.toSampleId,
        travelMode,
      })
      await refreshTracking()
    },
    openRecording: (edit: ModeBadgeEdit) => {
      setGpsStretch((current) => ({ ...edit, request: (current?.request ?? 0) + 1 }))
      openManagement('gps')
    },
  } : null

  return (
    <TravelModeEditContext value={travelModeEditing}>
    <PlanningSessionContext value={{ accessToken, itineraryRevision, onPreview: setPlanningPreview, saveError: mutationError, panelHost: planningPanelHost, stopCardHost, onPanelOpenChange: setPlanningPanelOpen, airportTransferRequest, onAirportTransferSelect: canMutate ? handleAirportTransferSelect : undefined,
      connectionMap: {
        location: draftConnectionLocation, active: mapPointTarget === 'connection',
        start: (initial) => { setDraftConnectionLocation(initial); handleMapPointTargetChange('connection') },
        stop: () => handleMapPointTargetChange(null),
      },
      stayMap: {
        location: draftStayLocation, active: mapPointTarget === 'stay',
        start: (initial, name) => { setDraftStayLocation(initial); setStayPinName(name || null); handleMapPointTargetChange('stay') },
        stop: () => { if (mapPointTarget === 'stay') handleMapPointTargetChange(null) },
      },
      stopMarkerMap: {
        active: mapPointTarget === 'stop-marker',
        start: () => { setDraftStopMarkerLocation(null); handleMapPointTargetChange('stop-marker') },
      },
    }}>
    <div className="relative z-0 -mx-4 min-h-[calc(100dvh-4rem-1px)] w-[calc(100%+2rem)] overflow-x-clip sm:-mx-6 sm:w-[calc(100%+3rem)] lg:mx-0 lg:left-1/2 lg:h-[calc(100dvh-4rem-1px)] lg:w-screen lg:-translate-x-1/2 lg:overflow-clip lg:px-6 lg:py-3">
      <div className="min-h-0 w-full lg:h-full">
        <div
          className={cn(
            'grid min-h-0 gap-4 lg:h-full',
            canSwitchModes
              ? 'lg:grid-cols-[minmax(28rem,45%)_minmax(0,1fr)]'
              : 'lg:grid-cols-[minmax(28rem,42%)_minmax(0,1fr)]',
          )}
        >
          <div
            className={cn(
              'min-h-0 min-w-0',
              canSwitchModes &&
                'lg:grid lg:grid-cols-[4.75rem_minmax(0,1fr)] lg:gap-3',
            )}
          >
            {canSwitchModes ? (
              <TripModeDock mode={mode} onModeChange={handleModeChange} />
            ) : null}
            <TripSidebar
              accessToken={accessToken}
              shareToken={shareToken}
              canManageTrip={canManageTrip}
              canMutate={canMutate}
              currentUserId={currentUser?.id ?? null}
              draftPostLocation={draftPostLocation}
              draftStopLocation={draftStopLocation}
              gpsPostCandidates={gpsPostCandidates}
              gpsPostCandidate={selectedGpsPostCandidate}
              focusedPostId={focusedPostId}
              isMutating={isMutating}
              isTripOngoing={isTripCurrentlyOngoing}
              mapPointTarget={mapPointTarget}
              mode={visibleMode}
              mutationError={activeDialog === null ? mutationError : null}
              onMapPointTargetChange={handleMapPointTargetChange}
              onGpsPostCandidateSelect={handleGpsPostCandidateSelect}
              onPostMarkerSelect={handleMapPostSelect}
              onCreateStop={handleCreateStop}
              onFocusedPostChange={handleFocusedPostChange}
              onViewedPostChange={handleViewedPostChange}
              onPostSocialSummary={handlePostSocialSummary}
              onOpenManagement={openManagement}
              onEditPost={handleEditPost}
              onPostDelete={handlePostDelete}
              onPostConflictReload={handlePostConflictReload}
              onPostConflictKeep={handlePostConflictKeep}
              onPostPublish={handlePostPublish}
              onPostSubmit={handlePostSubmit}
              postConflict={postConflict}
              onPlanningViewChange={handlePlanningViewChange}
              onRefreshConnectionRoute={handleConnectionRouteRefresh}
              stopCard={{
                openStopId,
                onOpenStop: handleOpenStop,
                onCloseStop: handleCloseStop,
                onStopUpdate: handleStopUpdate,
                onStopNotesSaved: handleStopNotesSaved,
                tripEndDate: trip.endDate || null,
                onMoveTripEnd: canManageTrip ? handleMoveTripEnd : undefined,
                onStayCreate: handleStayCreate,
                onStayUpdate: handleStayUpdate,
                onStayDelete: handleStayDelete,
                onStayHover: setHoveredStayId,
                highlightedStopId: hoveredStopId,
                onStopHover: setHoveredStopId,
              }}
              onStopDelete={handleStopDelete}
              onConnectionSave={handleConnectionSave}
              onConnectionCreate={handleConnectionCreate}
              onConnectionDelete={handleConnectionDelete}
              onTravelingViewChange={handleTravelingViewChange}
              pendingAction={mediaStatus ?? pendingAction}
              postScrollRequest={postScrollRequest}
              newPostIds={newPostIds}
              editingPostId={editingPostId}
              planningView={planningView}
              planningReady={planningLoadKey === `${tripId}:${currentUserId}`}
              reserveMobileModeSwitchSpace={canSwitchModes}
              showMobileTravelMap={shouldUseMobileMapPicker}
              routeOverview={routeOverview}
              stops={plannedStops}
              trip={trip}
              connections={connections}
              trackingGeometry={trackingGeometry}
              tripMembers={tripMembers}
              travelPosts={travelPosts}
              travelingView={travelingView}
            />
          </div>
          {!shouldUseMobileMapPicker ? (
            <MapWorkspace
              onPlanningPanelHostChange={setPlanningPanelHost}
              onStopCardHostChange={setStopCardHost}
              focusedStopId={visibleMode === 'planning' ? openStopId : null}
              onClearFocusedStop={visibleMode === 'planning' ? handleCloseStop : undefined}
              stayPins={planningStayPins}
              mapPointHint={mapPointTarget === 'stay' ? {
                label: `Click the map to place ${stayPinName ?? 'the stay'}`,
                onCancel: () => handleMapPointTargetChange(null),
              } : markerStop ? {
                label: draftStopMarkerLocation ? 'Marker location selected' : 'Click the map to choose a location',
                onCancel: () => handleMapPointTargetChange(null),
                confirm: {
                  disabled: !draftStopMarkerLocation || Boolean(pendingAction) || Boolean(markerPointError),
                  error: markerPointError,
                  onClick: () => {
                    if (draftStopMarkerLocation) confirmStopMarkerPoint(draftStopMarkerLocation.coordinates)
                  },
                },
              } : null}
              highlightedStopId={visibleMode === 'planning' ? hoveredStopId ?? openStopId : null}
              onStopHover={visibleMode === 'planning' ? setHoveredStopId : undefined}
              onStopSelect={visibleMode === 'planning' ? handleOpenStop : undefined}
              planningPreview={planningPanelOpen ? planningPreview : null}
              draftMapLocation={activeDraftMapLocation}
              mapPointEnabled={mapPointTarget !== null}
              focusedPostId={focusedPostId}
              gpsPostCandidates={gpsPostCandidates}
              isTripOngoing={isTripCurrentlyOngoing}
              onDraftMapPointSelect={handleDraftMapPointSelect}
              onGpsPostCandidateSelect={handleGpsPostCandidateSelect}
              onPostMarkerSelect={handleMapPostSelect}
              routeMode={mapRouteMode}
              stops={visibleStops}
              connections={visibleMode === 'traveling' ? routeOverview.connections : planningPreview ? connections.some((connection) => connection.id === planningPreview.id)
                ? connections.map((connection) => connection.id === planningPreview.id ? planningPreview : connection)
                : [...connections, planningPreview] : connections}
              trackingGeometry={trackingGeometry}
              travelPosts={travelPosts}
            />
          ) : null}
        </div>
      </div>

      {canMutate ? (
        <TripManagementDialog
          accessToken={accessToken}
          canManageLiveSharing={canManageTrip}
          canManageTrip={canManageTrip}
          immichEnabled={immichEnabled}
          error={mutationError}
          isSaving={isMutating}
          mediaStatus={mediaStatus}
          members={tripMembers}
          onClose={closeDialog}
          onCreateLink={handleShareLinkCreate}
          onDeleteTrip={handleTripDelete}
          onInviteMember={handleMemberAdd}
          onInviteViewer={handleViewerAdd}
          onRemoveMember={handleMemberRemove}
          onRemoveViewer={handleViewerRemove}
          onDeleteLink={handleShareLinkDelete}
          onRevokeLink={handleShareLinkRevoke}
          onRestoreLink={handleShareLinkRestore}
          onUpdateLink={handleShareLinkUpdate}
          gpsStretch={gpsStretch}
          onTrackingChanged={() => {
            // Mode edits and deletions change public geometry, so reload the
            // authoritative timeline rather than patching it locally.
            void refreshTracking()
          }}
          onUpdateMemberRole={handleMemberRoleChange}
          onSaveSettings={handleTripSettingsSave}
          onSectionChange={(section) => {
            navigateTripDetailUrlState(
              { managementSection: section },
              'replace',
            )
          }}
          open={activeDialog === 'management'}
          section={managementSection}
          shareLinks={tripShareLinks}
          tripId={tripId}
          trip={trip}
          viewers={tripViewers}
        />
      ) : null}
      <ConnectionDeletionDialog connections={connectionDeletionConnections}
        onCancel={cancelConnectionDeletion} onConfirm={() => finishConnectionDeletion(true)} />
      <MobileMapPointPicker
        focusedStopId={markerStop?.id}
        initialLocation={mobileMapPickerLocation}
        isTripOngoing={isTripCurrentlyOngoing}
        onCancel={() => {
          setMobileMapPickerTarget(null)
          if (!mobileMapPickerLocation || mobileMapPickerTarget === 'stop-marker') {
            setMapPointTarget(null)
          }
        }}
        onConfirm={(coordinates) => {
          if (mobileMapPickerTarget === 'stop-marker') {
            confirmStopMarkerPoint(coordinates)
            return
          }
          if (mobileMapPickerTarget) {
            applyDraftMapPointLocation(mobileMapPickerTarget, coordinates)
            setMapPointTarget(mobileMapPickerTarget)
          }
          setMobileMapPickerTarget(null)
        }}
        open={Boolean(mobileMapPickerTarget && shouldUseMobileMapPicker)}
        routeMode={mobileMapPickerRouteMode}
        stayPins={markerStop ? planningStayPins : undefined}
        stops={mobileMapPickerStops}
        target={mobileMapPickerTarget}
        connections={mobileMapPickerTarget === 'post' ? routeOverview.connections : connections}
        trackingGeometry={trackingGeometry}
        travelPosts={travelPosts}
        validatePoint={markerStop ? validateStopMarkerPoint : undefined}
      />
      {canSwitchModes ? (
        <MobileModeSwitch
          mode={mode}
          onModeChange={handleModeChange}
        />
      ) : null}
    </div>
    </PlanningSessionContext>
    </TravelModeEditContext>
  )
}

async function createReverseGeocodedDraftMapPointLocation(
  coordinates: L.LatLngTuple,
  target: MapPointTarget,
  accessToken: string | null,
): Promise<DraftPostLocation> {
  const fallbackLocation = createDraftMapPointLocation(coordinates, target)
  const results = await reverseGeocodePlaces({
    accessToken,
    latitude: coordinates[0],
    limit: 1,
    longitude: coordinates[1],
  })
  const nearestPlace = results[0]?.place

  if (!nearestPlace) {
    return fallbackLocation
  }

  const prefix = target === 'stop' ? 'Near' : 'At'
  return {
    coordinates,
    label: `${prefix} ${getPlaceNameLabel(nearestPlace)}`,
    placeName: getPlaceNameLabel(nearestPlace),
  }
}

function hasSameCoordinates(
  left: L.LatLngTuple | undefined,
  right: L.LatLngTuple,
) {
  return Boolean(
    left &&
      Math.abs(left[0] - right[0]) < 0.00001 &&
      Math.abs(left[1] - right[1]) < 0.00001,
  )
}

function createLoadingTrip(tripId: string): TripViewModel {
  return {
    description: '',
    endDate: '',
    id: tripId,
    name: 'Loading trip',
    startDate: '',
    visibility: 'PRIVATE',
  }
}

function readShareTokenFromUrl() {
  if (typeof window === 'undefined') {
    return null
  }

  return new URLSearchParams(window.location.search).get('share')
}

function toTripViewModel(trip: Trip): TripViewModel {
  return {
    description: trip.description,
    endDate: trip.end_date ?? '',
    id: trip.id,
    name: trip.name,
    startDate: trip.start_date,
    visibility: trip.visibility,
  }
}

function toTripUpdatePayload(
  draft: TripSettingsDraft,
  mediaId?: string,
): TripUpdatePayload {
  return {
    description: draft.description,
    end_date: draft.endDate,
    ...(mediaId ? { media_id: mediaId } : {}),
    name: draft.name,
    start_date: draft.startDate,
    visibility: draft.visibility,
  }
}

function toTripMemberViewModel(member: TripMember): TripMemberViewModel {
  return {
    email: getUserSubtitle(member.user),
    id: member.user_id,
    name: getUserDisplayName(member.user),
    profilePicture: member.user.profile_picture,
    role: member.role,
    userId: member.user_id,
    username: member.user.username,
  }
}

function toTripViewerViewModel(viewer: TripViewer): TripViewerViewModel {
  return {
    email: getUserSubtitle(viewer.user),
    id: viewer.user_id,
    name: getUserDisplayName(viewer.user),
    userId: viewer.user_id,
  }
}

function toShareLinkViewModel(
  link: TripShareLink | TripShareLinkCreateResponse,
): ShareLinkViewModel {
  return {
    displayName: link.display_name,
    displayNameLocked: link.display_name_locked,
    expiresAt: link.expires_at,
    id: link.id,
    label: link.label?.trim() || 'Untitled link',
    lastUsedAt: link.last_used_at
      ? formatDateTimeLabel(link.last_used_at)
      : null,
    interactionsEnabled: link.interactions_enabled,
    revokedAt: link.revoked_at,
    token: 'token' in link ? link.token : null,
    tripId: link.trip_id,
  }
}

function upsertById<TItem extends { id: string }>(
  items: readonly TItem[],
  item: TItem,
) {
  return items.some((currentItem) => currentItem.id === item.id)
    ? items.map((currentItem) =>
        currentItem.id === item.id ? item : currentItem,
      )
    : [item, ...items]
}

function toTravelTimelinePostViewModel(entry: PostTimelineEntry): TravelPost {
  return toTravelPostViewModel(
    entry.post,
    toTravelPostRouteViewModel(entry.route_after),
  )
}

function toTravelPostViewModel(
  post: Post,
  routeAfter: TravelPostRoute | null,
): TravelPost {
  const coordinates: L.LatLngTuple = [
    post.location.latitude,
    post.location.longitude,
  ]
  const media = post.media.map(toPostMediaViewModel)

  return {
    author: toPostAuthorViewModel(post.author),
    bubbleMediaId: post.bubble_media_id,
    coordinates,
    excerpt: post.body,
    id: post.id,
    isDraft: post.published_at === null,
    location: post.location.full_name || post.location.name,
    locationName: post.location.name,
    media,
    occurredAt: post.occurred_at,
    publishedAt: post.published_at,
    revision: post.revision,
    routeAfter,
    time: formatPostTime(post.occurred_at, post.occurred_timezone),
    title: post.title,
    social: {
      canInteract: post.social.can_interact,
      canLike: post.social.can_like,
      commentCount: post.social.comment_count,
      likeCount: post.social.like_count,
      viewerHasLiked: post.social.viewer_has_liked,
    },
  }

}

function toTravelPostRouteViewModel(
  route: PostTimelineRoute | PostTimelineOpeningRoute | null,
): TravelPostRoute | null {
  if (!route) {
    return null
  }

  const segments = route.segments.flatMap((segment) => {
    const coordinates = getGeoJsonLineStringCoordinates(segment.geometry)
    return coordinates
      ? [
          {
            coordinates,
            travelMode: segment.travel_mode,
            source: segment.source,
            visibleToMembersOnly: segment.visible_to_members_only,
            edit: segment.edit
              ? {
                  sessionId: segment.edit.session_id,
                  afterSampleId: segment.edit.after_sample_id,
                  toSampleId: segment.edit.to_sample_id,
                }
              : null,
          },
        ]
      : []
  })

  return segments.length > 0
    ? {
        durationSeconds:
          'duration_seconds' in route ? route.duration_seconds : null,
        segments,
      }
    : null
}

function toPostMediaViewModel(media: Post['media'][number]): PostMedia {
  return {
    alt: media.metadata.caption || `${media.media_type.toLowerCase()} media`,
    media_id: media.id,
    poster: media.media_type === 'VIDEO' ? media.urls.thumbnail ?? undefined : undefined,
    src: media.urls.content ?? '',
    thumbnail: media.urls.thumbnail ?? undefined,
    type: media.media_type === 'VIDEO' ? 'video' : 'image',
  }
}

/** Bed pins for the open stop's stays. Members only: viewers never get stays. */
/** Bed pins for every stay with a pin. With a card open, the other stops' stays are dimmed. */
function getStayPins(stops: readonly Stop[], openStopId: string | null, hoveredStayId: string | null): StayPin[] {
  return stops.flatMap((stop) => (stop.stays ?? []).flatMap((stay) => stay.location ? [{
    id: stay.id,
    stopId: stop.id,
    name: stay.name,
    stayType: stay.stay_type,
    booked: stay.status !== 'IDEA',
    highlighted: stay.id === hoveredStayId,
    dimmed: openStopId !== null && stop.id !== openStopId,
    latitude: stay.location.latitude,
    longitude: stay.location.longitude,
  }] : []))
}

function toCreateStopPayload(draft: CreateStopDraft): ItineraryStopCreatePayload {
  return {
    incoming_connection: null,
    location: toLocationInput(draft.placeId, draft.coordinates),
    outgoing_connection: null,
    placement: { after_stop_id: draft.afterStopId },
    planned_start_date: draft.plannedStartDate,
    planned_nights: draft.plannedNights,
    title: draft.title,
  }
}

function toConnectionPayload(draft: ConnectionEditDraft): ItineraryConnectionReplacePayload {
  return connectionWritePayload(draft)
}

function toPostCreatePayload(
  draft: PostSubmitDraft,
  mediaIds: string[],
): PostCreatePayload {
  return {
    body: draft.story,
    bubble_media_id: draft.bubbleMediaId,
    location: toLocationInput(draft.placeId, draft.coordinates),
    media_ids: mediaIds,
    occurred_at: draft.occurredAt,
    publish: draft.publish,
    title: draft.title,
  }
}

function toPostUpdatePayload(
  draft: PostSubmitDraft,
  mediaIds: string[],
): PostUpdatePayload {
  return {
    body: draft.story,
    bubble_media_id: draft.bubbleMediaId,
    location: toLocationInput(draft.placeId, draft.coordinates),
    media_ids: mediaIds,
    occurred_at: draft.occurredAt,
    title: draft.title,
  }
}

function toLocationInput(placeId: string | null, coordinates: L.LatLngTuple) {
  if (placeId) {
    return { place_id: placeId }
  }

  return toLocationCoordinatesInput(coordinates)
}

function toLocationCoordinatesInput([latitude, longitude]: L.LatLngTuple) {
  return { latitude, longitude }
}

function getPostDraftMediaIds(media: readonly PostMedia[]) {
  return media
    .map((item) => item.media_id ?? null)
    .filter((mediaId): mediaId is string => Boolean(mediaId))
}
