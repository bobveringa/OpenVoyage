import type { TravelMode } from '@/api/client'
import { getItem, setItem } from '@/native/kv-storage'

// Which location API the native service records with. 'auto' picks Google
// Play Services where it exists and the framework's own provider where it
// doesn't, so a de-Googled device works without the user knowing what any of
// this means; the explicit values are the escape hatch for devices where the
// automatic choice guesses wrong (microG reports Play Services as present but
// implements the fused API only partially).
export type LocationSource = 'auto' | 'gms' | 'platform'

// How hard the OS is asked to work for each fix. Replaces the old
// highAccuracy boolean: the precision slider needs a real power lever, and
// both location engines expose three tiers rather than two.
export type PowerLevel = 'low' | 'balanced' | 'high'

export type TrackingMode = 'smart' | 'manual'

// Positions on the precision slider, lowest power first. Stored as a number so
// the slider maps straight onto it.
export const PRECISION_LEVELS = [1, 2, 3, 4, 5] as const
export type PrecisionLevel = (typeof PRECISION_LEVELS)[number]

export type PrecisionPreset = {
  level: PrecisionLevel
  label: string
  // Requested background interval. Android may batch fixes.
  baselineSeconds: number
  powerLevel: PowerLevel
}

// Four sparse request profiles plus a high-detail option. Android can deliver
// fixes in batches.
export const PRECISION_PRESETS: readonly PrecisionPreset[] = [
  { baselineSeconds: 3600, label: 'Ultra light', level: 1, powerLevel: 'low' },
  { baselineSeconds: 900, label: 'Light', level: 2, powerLevel: 'low' },
  { baselineSeconds: 600, label: 'Balanced', level: 3, powerLevel: 'balanced' },
  { baselineSeconds: 360, label: 'High', level: 4, powerLevel: 'high' },
  { baselineSeconds: 10, label: 'Max detail', level: 5, powerLevel: 'high' },
]

export const MANUAL_INTERVAL_OPTIONS_SECONDS = [10, 30, 60, 120, 300] as const

export type TrackingSettings = {
  mode: TrackingMode
  // Smart mode: one control, because a single power/precision axis is far
  // easier to reason about than the interval + smart toggle + battery-saver
  // trio it replaces (whose interaction nobody could explain).
  smartPrecision: PrecisionLevel
  // Manual mode: exactly what it says, honored as given.
  manualIntervalSeconds: number
  manualPowerLevel: PowerLevel
  // No longer user-editable (U2): travel mode is a property of the current
  // leg of the trip, not a device preference, and lives on the recording's
  // own state instead (see PendingSession.currentTravelMode). Kept here,
  // pinned to 'UNKNOWN' by sanitize(), only so old stored settings round-trip
  // without a dedicated migration.
  defaultTravelMode: TravelMode
  // Advanced — applies to both modes. The accuracy cutoff is deliberately not
  // here: it is derived from the active power tier (see accuracyCutoffFor),
  // because the right value depends on what that tier can deliver rather than
  // on anything the user can sensibly judge.
  distanceFilterMeters: number
  locationSource: LocationSource
  // U3: when true, the uploader pauses on anything other than Wi-Fi rather
  // than spending the user's cellular data. Recorded points are never lost —
  // they stay queued and upload automatically once Wi-Fi is back.
  wifiOnlyUpload: boolean
  // Play phones only: Android activity recognition hints for transport mode
  // icons. null until the user answered the optional setup step.
  activityHints: boolean | null
}

export const DEFAULT_TRACKING_SETTINGS: TrackingSettings = {
  activityHints: null,
  defaultTravelMode: 'UNKNOWN',
  distanceFilterMeters: 0,
  locationSource: 'auto',
  manualIntervalSeconds: 30,
  manualPowerLevel: 'high',
  mode: 'smart',
  smartPrecision: 3,
  wifiOnlyUpload: false,
}

const STORAGE_KEY = 'openvoyage.tracking.settings'

export function precisionPreset(level: PrecisionLevel): PrecisionPreset {
  return (
    PRECISION_PRESETS.find((preset) => preset.level === level) ??
    PRECISION_PRESETS[2]
  )
}

/** The interval and power a recording starts from, before smart mode adapts. */
export function baselineFor(settings: TrackingSettings): {
  intervalSeconds: number
  powerLevel: PowerLevel
} {
  if (settings.mode === 'manual') {
    return {
      intervalSeconds: settings.manualIntervalSeconds,
      powerLevel: settings.manualPowerLevel,
    }
  }
  const preset = precisionPreset(settings.smartPrecision)
  return { intervalSeconds: preset.baselineSeconds, powerLevel: preset.powerLevel }
}

export async function readTrackingSettings(): Promise<TrackingSettings> {
  const rawValue = await getItem(STORAGE_KEY)
  if (!rawValue) {
    return DEFAULT_TRACKING_SETTINGS
  }

  try {
    const parsed = JSON.parse(rawValue) as Partial<TrackingSettings>
    // No migration from the pre-release shape on purpose: anything stored
    // without a recognisable `mode` predates this model and is replaced by
    // the current defaults rather than mapped forward.
    if (parsed.mode !== 'smart' && parsed.mode !== 'manual') {
      return DEFAULT_TRACKING_SETTINGS
    }
    return sanitize({ ...DEFAULT_TRACKING_SETTINGS, ...parsed })
  } catch {
    return DEFAULT_TRACKING_SETTINGS
  }
}

export async function writeTrackingSettings(
  settings: TrackingSettings,
): Promise<void> {
  await setItem(STORAGE_KEY, JSON.stringify(sanitize(settings)))
}

function sanitize(settings: TrackingSettings): TrackingSettings {
  // Drop the legacy notification-detail preference. The native status is now
  // fixed and is no longer refreshed from JavaScript state.
  const current = { ...settings } as TrackingSettings & { notificationDetail?: unknown }
  delete current.notificationDetail
  const level = PRECISION_LEVELS.includes(settings.smartPrecision)
    ? settings.smartPrecision
    : DEFAULT_TRACKING_SETTINGS.smartPrecision

  return {
    ...current,
    // U2: no longer a device preference. A stored value from before this
    // change (or from a stray write) is ignored rather than migrated.
    activityHints: typeof settings.activityHints === 'boolean' ? settings.activityHints : null,
    defaultTravelMode: DEFAULT_TRACKING_SETTINGS.defaultTravelMode,
    distanceFilterMeters: Math.max(0, settings.distanceFilterMeters),
    manualIntervalSeconds: Math.max(1, settings.manualIntervalSeconds),
    smartPrecision: level,
  }
}
