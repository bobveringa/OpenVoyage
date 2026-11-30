import { lucideIconHtml } from '@/lib/lucide-icon-html'
import { escapeHtml, getTravelModeLabel } from '@/pages/trip-detail/shared-utils'
import { getTravelModeIcon } from '@/pages/trip-detail/planning-utils'
import type { TravelMode } from '@/pages/trip-detail/models'

/** Runs shorter than this on screen get no badge. */
export const MODE_BADGE_MIN_RUN_PX = 80
/** A badge keeps this far from another badge and from post markers. */
export const MODE_BADGE_SPACING_PX = 48

export type ModeBadgeLatLng = readonly [number, number, number?]
type Point = { x: number; y: number }

export type ModeBadgeEdit = {
  sessionId: string
  afterSampleId: string
  toSampleId: string
}

export type ModeBadgeSegment = {
  coordinates: readonly ModeBadgeLatLng[]
  travelMode?: TravelMode
  visibleToMembersOnly?: boolean
  edit?: ModeBadgeEdit | null
}

export type ModeBadgeRun = {
  travelMode: TravelMode
  visibleToMembersOnly: boolean
  coordinates: ModeBadgeLatLng[]
  /** The run's range of GPS fixes, when every segment in it can be edited. */
  edit: ModeBadgeEdit | null
}

export type PlacedModeBadge = {
  run: ModeBadgeRun
  coordinate: ModeBadgeLatLng
}

function sameCoordinate(a: ModeBadgeLatLng | undefined, b: ModeBadgeLatLng | undefined) {
  return Boolean(a && b) && Math.abs(a![0] - b![0]) < 1e-9 && Math.abs(a![1] - b![1]) < 1e-9
}

function hasBadge(mode: TravelMode | undefined): mode is TravelMode {
  return mode !== undefined && mode !== 'UNKNOWN' && mode !== 'OTHER'
}

/**
 * Joins touching route segments with the same mode into runs. The backend also
 * splits a stretch at posts and at members-only boundaries; only the first of
 * those is joined across.
 */
export function buildModeRuns(segments: readonly ModeBadgeSegment[]): ModeBadgeRun[] {
  const runs: ModeBadgeRun[] = []
  let current: (ModeBadgeRun & { editable: boolean }) | null = null
  for (const segment of segments) {
    if (!hasBadge(segment.travelMode) || segment.coordinates.length < 2) {
      current = null
      continue
    }
    const visibleToMembersOnly = Boolean(segment.visibleToMembersOnly)
    const sessionId = segment.edit?.sessionId
    const joins = current
      && current.travelMode === segment.travelMode
      && current.visibleToMembersOnly === visibleToMembersOnly
      && (current.edit?.sessionId ?? null) === (sessionId ?? null)
      && sameCoordinate(current.coordinates[current.coordinates.length - 1], segment.coordinates[0])
    if (current && joins) {
      current.coordinates.push(...segment.coordinates.slice(1))
      current.editable = current.editable && Boolean(segment.edit)
      current.edit = current.editable && current.edit && segment.edit
        ? { ...current.edit, toSampleId: segment.edit.toSampleId }
        : null
      continue
    }
    current = {
      travelMode: segment.travelMode,
      visibleToMembersOnly,
      coordinates: [...segment.coordinates],
      edit: segment.edit ? { ...segment.edit } : null,
      editable: Boolean(segment.edit),
    }
    runs.push(current)
  }
  return runs.map(({ travelMode, visibleToMembersOnly, coordinates, edit }) => ({
    travelMode, visibleToMembersOnly, coordinates, edit,
  }))
}

function pixelDistance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

/** The point halfway along the projected line, and the line's length in pixels. */
function halfway(points: readonly Point[]) {
  const lengths = points.slice(1).map((point, index) => pixelDistance(points[index]!, point))
  const total = lengths.reduce((sum, length) => sum + length, 0)
  let remaining = total / 2
  for (const [index, length] of lengths.entries()) {
    if (remaining <= length && length > 0) {
      return { total, index, fraction: remaining / length }
    }
    remaining -= length
  }
  return { total, index: Math.max(0, lengths.length - 1), fraction: 1 }
}

/**
 * Places one badge per run at its half-distance point on screen. Short runs and
 * badges too close to an earlier badge or a post marker are skipped; earlier
 * runs win.
 */
export function placeModeBadges(
  runs: readonly ModeBadgeRun[],
  project: (coordinate: ModeBadgeLatLng) => Point,
  obstacles: readonly Point[] = [],
): PlacedModeBadge[] {
  const placed: PlacedModeBadge[] = []
  const taken: Point[] = [...obstacles]
  for (const run of runs) {
    const points = run.coordinates.map(project)
    const { total, index, fraction } = halfway(points)
    if (total < MODE_BADGE_MIN_RUN_PX) continue
    const from = points[index]!
    const to = points[index + 1] ?? from
    const position = { x: from.x + (to.x - from.x) * fraction, y: from.y + (to.y - from.y) * fraction }
    if (taken.some((point) => pixelDistance(point, position) < MODE_BADGE_SPACING_PX)) continue
    const start = run.coordinates[index]!
    const end = run.coordinates[index + 1] ?? start
    taken.push(position)
    placed.push({
      run,
      coordinate: [start[0] + (end[0] - start[0]) * fraction, start[1] + (end[1] - start[1]) * fraction],
    })
  }
  return placed
}

const iconMarkup = new Map<TravelMode, string>()

export function travelModeIconHtml(mode: TravelMode) {
  let markup = iconMarkup.get(mode)
  if (markup === undefined) {
    markup = lucideIconHtml(getTravelModeIcon(mode), 14)
    iconMarkup.set(mode, markup)
  }
  return markup
}

export function modeBadgeHtml(run: ModeBadgeRun) {
  const label = escapeHtml(run.edit ? `${getTravelModeLabel(run.travelMode)}. Change transport` : getTravelModeLabel(run.travelMode))
  const attributes = [
    'class="trip-map-mode-badge"',
    `data-travel-mode="${run.travelMode}"`,
    `data-members-only="${run.visibleToMembersOnly}"`,
    `data-editable="${Boolean(run.edit)}"`,
    `title="${label}"`,
    `aria-label="${label}"`,
    run.edit ? 'role="button" tabindex="0"' : 'role="img"',
  ]
  return `<span ${attributes.join(' ')}>${travelModeIconHtml(run.travelMode)}</span>`
}
