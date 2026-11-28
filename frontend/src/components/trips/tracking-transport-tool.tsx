import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronsDown, Scissors, UserRound } from 'lucide-react'

import type { TrackSample, TravelMode } from '@/api/client'
import { Button } from '@/components/ui/button'
import { formatDateTime, useClockFormat } from '@/lib/date-time'
import { cn } from '@/lib/utils'
import { getTravelModeIcon } from '@/pages/trip-detail/planning-utils'
import { getTravelModeLabel } from '@/pages/trip-detail/shared-utils'
import {
  groupModeRuns,
  listedModeRuns,
  runOfSample,
  type ModeRun,
} from './tracking-mode-runs'
import { TravelModePicker } from './travel-mode-picker'

export type ModeRange =
  | { fromSampleId: string; toSampleId: string }

function runLabel(run: ModeRun) {
  if (run.travelMode === 'UNKNOWN') return run.source === 'USER' ? 'No mode' : 'No icon'
  return getTravelModeLabel(run.travelMode)
}

function formatDistance(meters: number) {
  return meters >= 1000 ? `${(meters / 1000).toFixed(meters >= 10_000 ? 0 : 1)} km` : `${Math.round(meters)} m`
}

/**
 * The editor's Transport tool: the recording as a list of stretches with one
 * mode each. Changes are saved straight away, outside the point draft.
 */
export function TrackingTransportTool({
  samples,
  selectedPointId,
  canEdit,
  disabledReason,
  busy,
  initialRange = null,
  onHighlight,
  onFocus,
  onApply,
}: {
  samples: readonly TrackSample[]
  /** The point picked on the map, for "Split from point". */
  selectedPointId: string
  canEdit: boolean
  /** Why changes can't be made right now, if they can't. */
  disabledReason: string | null
  busy: boolean
  /** A stretch to start with selected, e.g. one picked on the travel map. */
  initialRange?: { afterSampleId: string; toSampleId: string } | null
  onHighlight: (sampleIds: readonly string[] | null) => void
  /** Selected stretches: the map zooms to them. */
  onFocus: (sampleIds: readonly string[]) => void
  onApply: (range: ModeRange, travelMode: TravelMode | null) => Promise<void>
}) {
  const { preference } = useClockFormat()
  const runs = useMemo(() => groupModeRuns(samples), [samples])
  const listed = useMemo(() => listedModeRuns(runs), [runs])
  // A recording over several days needs the date on each row, not just times.
  const multiDay = samples.length > 1
    && new Date(samples[0]!.recorded_at).toDateString() !== new Date(samples[samples.length - 1]!.recorded_at).toDateString()
  const timeFormat = multiDay ? { dateStyle: 'short', timeStyle: 'short' } as const : { timeStyle: 'short' } as const
  const [selection, setSelection] = useState<{ anchor: string; first: string; last: string } | null>(() => {
    if (!initialRange) return null
    // The listed stretches that overlap the hops after `afterSampleId` up to `toSampleId`.
    const position = new Map(samples.map((sample, index) => [sample.id, index]))
    const from = (position.get(initialRange.afterSampleId) ?? -2) + 1
    const to = position.get(initialRange.toSampleId) ?? -1
    const overlapping = listed.filter((run) =>
      (position.get(run.lastId) ?? -1) >= from && (position.get(run.firstId) ?? Infinity) <= to)
    if (!overlapping.length) return null
    return { anchor: overlapping[0]!.firstId, first: overlapping[0]!.firstId, last: overlapping[overlapping.length - 1]!.firstId }
  })
  const [splitting, setSplitting] = useState(false)
  const list = useRef<HTMLUListElement>(null)

  const indexOf = (run: ModeRun | undefined) => (run ? listed.findIndex((item) => item.firstId === run.firstId) : -1)
  const firstIndex = selection ? listed.findIndex((run) => run.firstId === selection.first) : -1
  const lastIndex = selection ? listed.findIndex((run) => run.firstId === selection.last) : -1
  const selectedRuns = firstIndex >= 0 && lastIndex >= firstIndex ? listed.slice(firstIndex, lastIndex + 1) : []
  const pointRun = runOfSample(runs, selectedPointId)
  const splitStart = pointRun ? pointRun.sampleIds[pointRun.sampleIds.indexOf(selectedPointId) + 1] : undefined
  const locked = !canEdit || busy || disabledReason !== null

  const highlightRuns = (items: readonly ModeRun[]) => onHighlight(items.length ? items.flatMap((run) => run.sampleIds) : null)
  const focusRuns = (items: readonly ModeRun[]) => {
    highlightRuns(items)
    if (items.length) onFocus(items.flatMap((run) => run.sampleIds))
  }

  // A stretch handed over from the map: show it selected, in view.
  const opened = useRef(false)
  useEffect(() => {
    if (opened.current || !selectedRuns.length) return
    opened.current = true
    focusRuns(selectedRuns)
    list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the stretch opened with the tool
  }, [selectedRuns.length])

  const select = (run: ModeRun, extend: boolean) => {
    setSplitting(false)
    const index = indexOf(run)
    if (extend && selection) {
      const anchor = listed.findIndex((item) => item.firstId === selection.anchor)
      const [from, to] = anchor <= index ? [anchor, index] : [index, anchor]
      const next = { anchor: selection.anchor, first: listed[from]!.firstId, last: listed[to]!.firstId }
      setSelection(next)
      focusRuns(listed.slice(from, to + 1))
      return
    }
    setSelection({ anchor: run.firstId, first: run.firstId, last: run.firstId })
    focusRuns([run])
  }

  const apply = async (travelMode: TravelMode | null) => {
    if (splitting && splitStart && pointRun) {
      await onApply({ fromSampleId: splitStart, toSampleId: pointRun.lastId }, travelMode)
      setSplitting(false)
      return
    }
    if (!selectedRuns.length) return
    await onApply({ fromSampleId: selectedRuns[0]!.firstId, toSampleId: selectedRuns[selectedRuns.length - 1]!.lastId }, travelMode)
    setSelection(null)
    onHighlight(null)
  }

  const nextRun = lastIndex >= 0 ? listed[lastIndex + 1] : undefined
  const pickerOpen = canEdit && (splitting || selectedRuns.length > 0)

  return (
    <section aria-label="Transport" className="space-y-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-semibold">Transport</h3>
        <span className="text-xs text-muted-foreground">{listed.length} stretch{listed.length === 1 ? '' : 'es'}</span>
      </div>
      {disabledReason ? <p className="text-sm text-muted-foreground" role="status">{disabledReason}</p> : null}
      <ul aria-label="Transport stretches" ref={list} className="max-h-72 divide-y divide-border overflow-auto rounded-xl border border-border">
        {listed.map((run) => {
          const Icon = getTravelModeIcon(run.travelMode)
          const selected = selectedRuns.includes(run)
          return (
            <li key={run.firstId}>
              <button
                aria-pressed={selected}
                className={cn(
                  'flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted disabled:cursor-default',
                  selected && 'bg-primary/10',
                )}
                data-travel-mode={run.travelMode}
                disabled={busy}
                onClick={(event) => select(run, event.shiftKey)}
                onMouseEnter={() => highlightRuns([run])}
                onMouseLeave={() => highlightRuns(selectedRuns)}
                type="button"
              >
                <Icon aria-hidden="true" className="size-4 shrink-0 text-primary" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 font-medium">
                    {runLabel(run)}
                    {run.source === 'USER' ? (
                      <span className="inline-flex items-center gap-0.5 text-xs font-normal text-muted-foreground" title="Set by you">
                        <UserRound aria-hidden="true" className="size-3" />set by you
                      </span>
                    ) : null}
                  </span>
                  <span className="block text-xs text-muted-foreground tabular-nums">
                    {formatDateTime(new Date(run.startedAt), timeFormat, preference)}–{formatDateTime(new Date(run.endedAt), new Date(run.endedAt).toDateString() === new Date(run.startedAt).toDateString() ? { timeStyle: 'short' } : timeFormat, preference)}
                    {' · '}{formatDistance(run.distanceMeters)}
                    {run.medianSpeedMps !== null ? ` · ${Math.round(run.medianSpeedMps * 3.6)} km/h` : ''}
                  </span>
                </span>
              </button>
            </li>
          )
        })}
        {!listed.length ? <li className="p-3 text-sm text-muted-foreground">No points in this recording.</li> : null}
      </ul>
      {canEdit ? (
        <div className="grid grid-cols-2 gap-2">
          <Button
            className="min-h-11 px-3 text-sm"
            disabled={locked || !nextRun}
            onClick={() => nextRun && select(nextRun, true)}
            title="Add the next stretch to the selection"
            type="button"
            variant="outline"
          >
            <ChevronsDown aria-hidden="true" className="size-4 shrink-0" />Extend to next
          </Button>
          <Button
            className="min-h-11 px-3 text-sm"
            disabled={locked || !splitStart}
            onClick={() => {
              setSelection(null)
              setSplitting(true)
              if (pointRun && splitStart) {
                const rest = pointRun.sampleIds.slice(pointRun.sampleIds.indexOf(splitStart) - 1)
                onHighlight(rest)
                onFocus(rest)
              }
            }}
            title="Change the mode from the point picked on the map to the end of its stretch"
            type="button"
            variant="outline"
          >
            <Scissors aria-hidden="true" className="size-4 shrink-0" />Split from point
          </Button>
        </div>
      ) : null}
      {canEdit && !splitStart ? (
        <p className="text-xs text-muted-foreground">Pick a point on the map to split from there. Shift-click rows to select several.</p>
      ) : null}
      {pickerOpen ? (
        <div className="space-y-2 rounded-xl border border-border p-3">
          <p className="text-sm font-medium">
            {splitting
              ? 'Mode from the selected point to the end of its stretch'
              : selectedRuns.length === 1 ? 'Mode for this stretch' : `Mode for ${selectedRuns.length} stretches`}
          </p>
          <TravelModePicker
            current={!splitting && selectedRuns.length === 1 ? selectedRuns[0] : null}
            disabled={locked}
            onPick={(travelMode) => void apply(travelMode)}
          />
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">Mode changes are saved straight away. A mode describes travel arriving at each point.</p>
    </section>
  )
}
