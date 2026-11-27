import type { TrackSample, TravelMode } from '@/api/client'
import { haversineMeters } from '@/tracking/geo'

/** AUTO stretches without a mode shorter than this are noise in the list. */
export const MIN_LISTED_UNKNOWN_METERS = 200

export type ModeRun = {
  firstId: string
  lastId: string
  startedAt: string
  endedAt: string
  travelMode: TravelMode
  source: 'AUTO' | 'USER'
  /** Every sample in the run, in order. */
  sampleIds: string[]
  /** Length of the hops into the run's samples: a sample's mode is the hop into it. */
  distanceMeters: number
  medianSpeedMps: number | null
}

type ModeSample = Pick<TrackSample, 'id' | 'recorded_at' | 'latitude' | 'longitude' | 'travel_mode' | 'travel_mode_source'>

function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

/** Consecutive samples with the same mode and source, as stretches. */
export function groupModeRuns(samples: readonly ModeSample[]): ModeRun[] {
  const runs: (ModeRun & { speeds: number[] })[] = []
  for (const [index, sample] of samples.entries()) {
    const previous = samples[index - 1]
    let run = runs[runs.length - 1]
    if (!run || run.travelMode !== sample.travel_mode || run.source !== sample.travel_mode_source) {
      run = {
        firstId: sample.id,
        lastId: sample.id,
        startedAt: sample.recorded_at,
        endedAt: sample.recorded_at,
        travelMode: sample.travel_mode,
        source: sample.travel_mode_source,
        sampleIds: [],
        distanceMeters: 0,
        medianSpeedMps: null,
        speeds: [],
      }
      runs.push(run)
    }
    run.lastId = sample.id
    run.endedAt = sample.recorded_at
    run.sampleIds.push(sample.id)
    if (previous) {
      const meters = haversineMeters(previous.latitude, previous.longitude, sample.latitude, sample.longitude)
      const seconds = (Date.parse(sample.recorded_at) - Date.parse(previous.recorded_at)) / 1000
      run.distanceMeters += meters
      if (seconds > 0) run.speeds.push(meters / seconds)
    }
  }
  return runs.map(({ speeds, ...run }) => ({ ...run, medianSpeedMps: median(speeds) }))
}

/** The runs worth listing: short AUTO stretches without a mode are hidden. */
export function listedModeRuns(runs: readonly ModeRun[]): ModeRun[] {
  return runs.filter((run) =>
    run.travelMode !== 'UNKNOWN' || run.source === 'USER' || run.distanceMeters >= MIN_LISTED_UNKNOWN_METERS)
}

/** The run a sample belongs to. */
export function runOfSample(runs: readonly ModeRun[], sampleId: string): ModeRun | undefined {
  return runs.find((run) => run.sampleIds.includes(sampleId))
}
