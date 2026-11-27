import {
  Battery,
  Check,
  ChevronDown,
  Loader2,
  MapPinned,
  Save,
  Server,
  SlidersHorizontal,
  Sparkles,
  Timer,
} from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { AccountSettingsLayout } from '@/components/users/account-settings-layout'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { LoadingState } from '@/components/ui/empty-state'
import { Select } from '@/components/ui/select'
import { getCurrentServerUrl, setStoredServerUrl } from '@/native/server-config'
import {
  isActivityRecognitionAvailable,
  requestActivityRecognition,
} from '@/native/tracking-onboarding'
import {
  MANUAL_INTERVAL_OPTIONS_SECONDS,
  PRECISION_PRESETS,
  precisionPreset,
  readTrackingSettings,
  writeTrackingSettings,
  type LocationSource,
  type PowerLevel,
  type PrecisionLevel,
  type TrackingMode,
  type TrackingSettings,
} from '@/tracking/tracking-settings'
import { useTracking } from '@/tracking/use-tracking'

const INTERVAL_OPTIONS = MANUAL_INTERVAL_OPTIONS_SECONDS.map((seconds) => ({
  label:
    seconds < 60
      ? `${seconds} seconds`
      : `${seconds / 60} minute${seconds === 60 ? '' : 's'}`,
  value: String(seconds),
}))

const POWER_OPTIONS: ReadonlyArray<{ label: string; value: PowerLevel }> = [
  { label: 'Battery saving', value: 'low' },
  { label: 'Balanced', value: 'balanced' },
  { label: 'High precision', value: 'high' },
]

const LOCATION_SOURCE_OPTIONS: ReadonlyArray<{
  label: string
  value: LocationSource
}> = [
  { label: 'Automatic (recommended)', value: 'auto' },
  { label: 'Google Play Services', value: 'gms' },
  { label: "This device's own GPS", value: 'platform' },
]

function describePrecision(level: PrecisionLevel): string {
  const preset = precisionPreset(level)
  const spacing =
    preset.baselineSeconds < 60
      ? `${preset.baselineSeconds} seconds`
      : `${preset.baselineSeconds / 60} minute${preset.baselineSeconds === 60 ? '' : 's'}`
  return `Requests a point about every ${spacing}. Android may deliver fixes in batches; lower settings use less power and leave larger gaps.`
}

export function TrackingSettingsPage({
  embedded = false,
  showServer = true,
}: {
  embedded?: boolean
  showServer?: boolean
}) {
  const { activeSession, notifySettingsChanged, queueStats } = useTracking()
  const [settings, setSettings] = useState<TrackingSettings | null>(null)
  const [serverUrl, setServerUrl] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [isSavingServer, setIsSavingServer] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  useEffect(() => {
    void readTrackingSettings().then(setSettings)
    setServerUrl(getCurrentServerUrl())
  }, [])

  if (!settings) {
    return <LoadingState label="Loading tracking settings" />
  }

  const queueNonEmpty = (queueStats?.sampleCount ?? 0) > 0
  const domainSwitchBlocked = Boolean(activeSession) || queueNonEmpty

  function updateSettings(patch: Partial<TrackingSettings>) {
    setSuccess(null)
    setSettings((current) => (current ? { ...current, ...patch } : current))
  }

  async function handleSave() {
    if (!settings || isSaving) {
      return
    }
    setIsSaving(true)
    setError(null)
    setSuccess(null)
    try {
      await writeTrackingSettings(settings)
      // Applies immediately to a recording in progress rather than only the
      // next one (B8) — a no-op when nothing is recording.
      notifySettingsChanged(settings)
      setSuccess('Tracking settings saved.')
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : 'Failed to save settings',
      )
    } finally {
      setIsSaving(false)
    }
  }

  async function handleSaveServer() {
    if (isSavingServer || domainSwitchBlocked) {
      return
    }
    setIsSavingServer(true)
    setError(null)
    setSuccess(null)
    try {
      await setStoredServerUrl(serverUrl)
      setSuccess('Server updated.')
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : 'Failed to update server',
      )
    } finally {
      setIsSavingServer(false)
    }
  }

  const content = (
    <div className="space-y-4">
      {error ? (
        <p className="text-sm font-medium text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {success ? (
        <p className="text-sm font-medium text-emerald-700" role="status">
          {success}
        </p>
      ) : null}

      <Card className="overflow-hidden shadow-none">
        <CardHeader className="pb-4">
          <CardTitle className="flex items-center gap-2 text-base">
            <MapPinned className="size-5" aria-hidden="true" />
            Route detail & battery
          </CardTitle>
          <CardDescription>
            {activeSession
              ? 'Changes apply to the recording running on this device.'
              : 'Choose route detail and battery use for this device.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <ModeTabs
            mode={settings.mode}
            onChange={(mode) => updateSettings({ mode })}
          />

          {settings.mode === 'smart' ? (
            <PrecisionSlider
              level={settings.smartPrecision}
              onChange={(smartPrecision) => updateSettings({ smartPrecision })}
            />
          ) : (
            <div className="grid gap-5 sm:grid-cols-2">
              <label className="space-y-1.5 text-sm">
                <span className="font-medium text-foreground">
                  Record a point every
                </span>
                <Select
                  ariaLabel="Recording interval"
                  onValueChange={(value) =>
                    updateSettings({ manualIntervalSeconds: Number(value) })
                  }
                  options={INTERVAL_OPTIONS}
                  value={String(settings.manualIntervalSeconds)}
                />
                <span className="block text-xs text-muted-foreground">
                  Requests a fixed interval. Android may deliver points in
                  batches.
                </span>
              </label>

              <label className="space-y-1.5 text-sm">
                <span className="font-medium text-foreground">Power use</span>
                <Select
                  ariaLabel="Power use"
                  onValueChange={(value) =>
                    updateSettings({ manualPowerLevel: value as PowerLevel })
                  }
                  options={POWER_OPTIONS}
                  value={settings.manualPowerLevel}
                />
                <span className="block text-xs text-muted-foreground">
                  How hard the phone works for each point. Lower settings can be
                  less accurate indoors and away from towns.
                </span>
              </label>
            </div>
          )}

          <ActivityHintsToggle
            enabled={settings.activityHints === true}
            onChange={(activityHints) => updateSettings({ activityHints })}
          />

          <AdvancedSection
            activeSession={Boolean(activeSession)}
            onChange={updateSettings}
            settings={settings}
          />
          <div className="border-t border-border pt-4">
            <Button
              className="h-11 w-full"
              disabled={isSaving}
              onClick={() => void handleSave()}
              type="button"
            >
              {isSaving ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : success === 'Tracking settings saved.' ? (
                <Check className="size-4" aria-hidden="true" />
              ) : (
                <Save className="size-4" aria-hidden="true" />
              )}
              {isSaving
                ? 'Saving…'
                : success === 'Tracking settings saved.'
                  ? 'Settings saved'
                  : 'Save settings'}
            </Button>
          </div>
        </CardContent>
      </Card>

      {showServer && (
        <details className="group rounded-2xl border border-border bg-card">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-semibold">
            Server connection
            <ChevronDown
              className="size-4 transition-transform group-open:rotate-180"
              aria-hidden="true"
            />
          </summary>
          <Card className="border-0 shadow-none">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Server className="size-5" aria-hidden="true" />
                Server
              </CardTitle>
              <CardDescription>
                Overrides which OpenVoyage server this device talks to. Only the
                current value is kept; it survives signing out. Changing servers
                signs you out and requires a new login.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <label className="grid max-w-xl gap-1.5 text-sm">
                <span className="font-medium text-foreground">Server URL</span>
                <Input
                  disabled={domainSwitchBlocked}
                  onChange={(event) => setServerUrl(event.target.value)}
                  placeholder="https://travel.example.com"
                  type="url"
                  value={serverUrl}
                />
              </label>

              {domainSwitchBlocked ? (
                <p className="text-xs text-amber-700">
                  Stop the active recording and let the queue finish syncing
                  before changing servers — queued points only make sense
                  against the server that owns them.
                </p>
              ) : null}

              <div>
                <Button
                  disabled={isSavingServer || domainSwitchBlocked}
                  onClick={() => void handleSaveServer()}
                  type="button"
                  variant="outline"
                >
                  {isSavingServer ? 'Saving…' : 'Save server'}
                </Button>
              </div>
            </CardContent>
          </Card>
        </details>
      )}
    </div>
  )

  return embedded ? (
    content
  ) : (
    <AccountSettingsLayout
      activeSection="tracking"
      onSectionChange={() => undefined}
    >
      {content}
    </AccountSettingsLayout>
  )
}

function ModeTabs({
  mode,
  onChange,
}: {
  mode: TrackingMode
  onChange: (mode: TrackingMode) => void
}) {
  const options: ReadonlyArray<{ label: string; value: TrackingMode }> = [
    { label: 'Smart', value: 'smart' },
    { label: 'Manual', value: 'manual' },
  ]

  return (
    <div
      aria-label="Tracking mode"
      className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1"
      role="group"
    >
      {options.map((option) => (
        <button
          aria-pressed={mode === option.value}
          className={`flex min-h-12 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            mode === option.value
              ? 'bg-card text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          key={option.value}
          onClick={() => onChange(option.value)}
          type="button"
        >
          {option.value === 'smart' ? (
            <Sparkles className="size-4" aria-hidden="true" />
          ) : (
            <Timer className="size-4" aria-hidden="true" />
          )}
          {option.label}
        </button>
      ))}
    </div>
  )
}

function PrecisionSlider({
  level,
  onChange,
}: {
  level: PrecisionLevel
  onChange: (level: PrecisionLevel) => void
}) {
  const preset = precisionPreset(level)

  return (
    <div className="space-y-4 rounded-xl bg-muted/50 p-4">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium text-foreground">Precision</span>
        <span className="text-sm font-semibold text-primary">
          {preset.label}
        </span>
      </div>

      <input
        aria-label="Precision"
        aria-valuetext={preset.label}
        className="h-8 w-full cursor-pointer accent-primary"
        list="precision-marks"
        max={PRECISION_PRESETS.length}
        min={1}
        onChange={(event) =>
          onChange(Number(event.target.value) as PrecisionLevel)
        }
        step={1}
        type="range"
        value={level}
      />
      <datalist id="precision-marks">
        {PRECISION_PRESETS.map((mark) => (
          <option key={mark.level} value={mark.level} />
        ))}
      </datalist>

      <div className="flex justify-between text-[11px] leading-4 text-muted-foreground">
        <span className="flex items-center gap-1">
          <Battery className="size-3" aria-hidden="true" />
          Save battery
        </span>
        <span className="flex items-center gap-1">
          More detail
          <MapPinned className="size-3" aria-hidden="true" />
        </span>
      </div>

      <p className="text-xs leading-5 text-muted-foreground">
        {describePrecision(level)}
      </p>
      {level <= 2 ? (
        <p className="text-xs leading-5 text-muted-foreground">
          Too few fixes for transport icons
        </p>
      ) : null}
    </div>
  )
}

function AdvancedSection({
  activeSession,
  settings,
  onChange,
}: {
  activeSession: boolean
  settings: TrackingSettings
  onChange: (patch: Partial<TrackingSettings>) => void
}) {
  return (
    <details className="group rounded-xl border border-border">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-medium text-foreground">
        <span className="flex items-center gap-2">
          <SlidersHorizontal className="size-4" aria-hidden="true" />
          Advanced
        </span>
        <ChevronDown
          aria-hidden="true"
          className="size-4 transition-transform group-open:rotate-180"
        />
      </summary>

      <div className="grid gap-5 border-t border-border px-4 py-4 sm:grid-cols-2">
        <label className="space-y-1.5 text-sm">
          <span className="font-medium text-foreground">
            Minimum distance between points
          </span>
          <Input
            min={0}
            onChange={(event) =>
              onChange({ distanceFilterMeters: Number(event.target.value) })
            }
            type="number"
            value={settings.distanceFilterMeters}
          />
          <span className="block text-xs text-muted-foreground">
            {settings.mode === 'smart'
              ? 'Not used in smart mode — the speed-based interval already spaces points out.'
              : 'In metres. 0 records on the interval alone.'}
          </span>
        </label>

        <label className="space-y-1.5 text-sm">
          <span className="font-medium text-foreground">Location source</span>
          <Select
            ariaLabel="Location source"
            disabled={activeSession}
            onValueChange={(value) =>
              onChange({ locationSource: value as LocationSource })
            }
            options={LOCATION_SOURCE_OPTIONS}
            value={settings.locationSource}
          />
          <span className="block text-xs text-muted-foreground">
            {settings.locationSource === 'platform'
              ? "Android's own provider. Works without Google Play Services."
              : settings.locationSource === 'gms'
                ? 'Requires Google Play Services; recording refuses to start without it.'
                : 'Google Play Services where available, the device’s own provider where not.'}
          </span>
          {activeSession ? (
            <span className="block text-xs text-amber-700">
              Stop the active recording to change this.
            </span>
          ) : null}
        </label>

        <label className="flex items-start gap-2.5 text-sm sm:col-span-2">
          <input
            checked={settings.wifiOnlyUpload}
            className="mt-0.5 size-4 accent-primary"
            onChange={(event) =>
              onChange({ wifiOnlyUpload: event.target.checked })
            }
            type="checkbox"
          />
          <span className="space-y-0.5">
            <span className="block font-medium text-foreground">
              Only upload over Wi-Fi
            </span>
            <span className="block text-xs text-muted-foreground">
              Recording keeps working on cellular data — only the upload waits.
              Points already recorded stay safely queued and sync automatically
              once Wi-Fi is back.
            </span>
          </span>
        </label>
      </div>
    </details>
  )
}

/** Play phones only: activity recognition hints for transport mode icons. */
function ActivityHintsToggle({
  enabled,
  onChange,
}: {
  enabled: boolean
  onChange: (enabled: boolean) => void
}) {
  const [available, setAvailable] = useState(false)
  const [denied, setDenied] = useState(false)
  useEffect(() => {
    void isActivityRecognitionAvailable().then(setAvailable).catch(() => setAvailable(false))
  }, [])
  if (!available) return null

  async function toggle(next: boolean) {
    setDenied(false)
    if (!next) {
      onChange(false)
      return
    }
    const granted = await requestActivityRecognition()
    setDenied(!granted)
    onChange(granted)
  }

  return (
    <label className="flex items-start gap-2.5 text-sm">
      <input
        checked={enabled}
        className="mt-0.5 size-4 accent-primary"
        onChange={(event) => void toggle(event.target.checked)}
        type="checkbox"
      />
      <span className="space-y-0.5">
        <span className="block font-medium text-foreground">Physical activity</span>
        <span className="block text-xs text-muted-foreground">
          Helps tell walking, cycling and driving apart. Only used to pick transport icons.
        </span>
        {denied ? (
          <span className="block text-xs text-destructive" role="alert">
            Android did not allow physical activity. You can allow it in the app's settings.
          </span>
        ) : null}
      </span>
    </label>
  )
}
