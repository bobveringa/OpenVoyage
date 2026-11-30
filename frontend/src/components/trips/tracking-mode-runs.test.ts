import { describe, expect, it } from 'vitest'

import type { TravelMode } from '@/api/client'
import { groupModeRuns, listedModeRuns, runOfSample } from './tracking-mode-runs'

// 0.001 degrees of latitude is about 111 m.
function sample(index: number, mode: TravelMode, source: 'AUTO' | 'USER' = 'AUTO', latitude = 51 + index * 0.001) {
  return {
    id: `s${index}`,
    recorded_at: new Date(Date.UTC(2026, 9, 19, 12, 0, index * 10)).toISOString(),
    latitude,
    longitude: 5,
    travel_mode: mode,
    travel_mode_source: source,
  }
}

describe('groupModeRuns', () => {
  it('groups consecutive samples with the same mode and source', () => {
    const runs = groupModeRuns([
      sample(0, 'WALK'), sample(1, 'WALK'), sample(2, 'CAR'), sample(3, 'CAR', 'USER'), sample(4, 'CAR', 'USER'),
    ])
    expect(runs.map((run) => [run.travelMode, run.source, run.firstId, run.lastId])).toEqual([
      ['WALK', 'AUTO', 's0', 's1'],
      ['CAR', 'AUTO', 's2', 's2'],
      ['CAR', 'USER', 's3', 's4'],
    ])
    expect(runs[2]!.startedAt).toBe(sample(3, 'CAR').recorded_at)
    expect(runs[2]!.endedAt).toBe(sample(4, 'CAR').recorded_at)
  })

  it('measures the hops into each sample of the run', () => {
    const [walk, car] = groupModeRuns([sample(0, 'WALK'), sample(1, 'WALK'), sample(2, 'CAR'), sample(3, 'CAR')])
    // The walk has one hop (into s1); the car has two (into s2 and s3).
    expect(walk!.distanceMeters).toBeCloseTo(111.2, 0)
    expect(car!.distanceMeters).toBeCloseTo(222.4, 0)
    // 111 m every 10 s.
    expect(car!.medianSpeedMps).toBeCloseTo(11.1, 1)
  })

  it('takes the median of hop speeds, so one spike does not count', () => {
    const runs = groupModeRuns([
      sample(0, 'CAR'), sample(1, 'CAR'), sample(2, 'CAR', 'AUTO', 51.1), sample(3, 'CAR', 'AUTO', 51.101), sample(4, 'CAR', 'AUTO', 51.102),
    ])
    expect(runs[0]!.medianSpeedMps).toBeCloseTo(11.1, 1)
  })

  it('has no speed for a single sample', () => {
    expect(groupModeRuns([sample(0, 'WALK')])[0]!.medianSpeedMps).toBeNull()
    expect(groupModeRuns([])).toEqual([])
  })
})

describe('listedModeRuns', () => {
  it('hides short automatic stretches without a mode, not ones set by a person', () => {
    const runs = groupModeRuns([
      sample(0, 'WALK'), sample(1, 'UNKNOWN'), sample(2, 'WALK'), sample(3, 'UNKNOWN', 'USER'), sample(4, 'WALK'),
      sample(5, 'UNKNOWN'), sample(6, 'UNKNOWN'), sample(7, 'UNKNOWN'),
    ])
    expect(listedModeRuns(runs).map((run) => run.firstId)).toEqual(['s0', 's2', 's3', 's4', 's5'])
  })
})

describe('runOfSample', () => {
  it('finds the stretch a sample is in', () => {
    const runs = groupModeRuns([sample(0, 'WALK'), sample(1, 'WALK'), sample(2, 'CAR')])
    expect(runOfSample(runs, 's1')?.firstId).toBe('s0')
    expect(runOfSample(runs, 'missing')).toBeUndefined()
  })
})
