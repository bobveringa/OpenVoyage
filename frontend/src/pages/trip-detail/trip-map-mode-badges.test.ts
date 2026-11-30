import { describe, expect, it } from 'vitest'

import {
  buildModeRuns,
  modeBadgeHtml,
  placeModeBadges,
  type ModeBadgeLatLng,
  type ModeBadgeSegment,
} from './trip-map-mode-badges'

// One degree is 1000 px in this projection, so distances are easy to read.
const project = ([lat, lon]: ModeBadgeLatLng) => ({ x: lon * 1000, y: -lat * 1000 })

function line(from: number, to: number, mode: ModeBadgeSegment['travelMode'], extra: Partial<ModeBadgeSegment> = {}): ModeBadgeSegment {
  return { coordinates: [[0, from], [0, to]], travelMode: mode, ...extra }
}

describe('buildModeRuns', () => {
  it('joins touching segments with the same mode across a post split', () => {
    const runs = buildModeRuns([line(0, 1, 'CAR'), line(1, 2, 'CAR'), line(2, 3, 'WALK')])
    expect(runs.map((run) => [run.travelMode, run.coordinates.length])).toEqual([['CAR', 3], ['WALK', 2]])
  })

  it('does not join across a members-only change', () => {
    const runs = buildModeRuns([line(0, 1, 'CAR'), line(1, 2, 'CAR', { visibleToMembersOnly: true })])
    expect(runs.map((run) => run.visibleToMembersOnly)).toEqual([false, true])
  })

  it('does not join segments whose ends do not touch', () => {
    expect(buildModeRuns([line(0, 1, 'CAR'), line(1.5, 2, 'CAR')])).toHaveLength(2)
  })

  it('does not join across different recordings', () => {
    const edit = (sessionId: string) => ({ edit: { sessionId, afterSampleId: 'a', toSampleId: 'b' } })
    expect(buildModeRuns([line(0, 1, 'CAR', edit('one')), line(1, 2, 'CAR', edit('two'))])).toHaveLength(2)
  })

  it('skips UNKNOWN and OTHER, which also break a run', () => {
    const runs = buildModeRuns([line(0, 1, 'CAR'), line(1, 2, 'UNKNOWN'), line(2, 3, 'CAR'), line(3, 4, 'OTHER')])
    expect(runs.map((run) => run.coordinates[0]![1])).toEqual([0, 2])
  })

  it('keeps the edit range from the first to the last segment only when all are editable', () => {
    const editable = buildModeRuns([
      line(0, 1, 'CAR', { edit: { sessionId: 's', afterSampleId: 'a', toSampleId: 'b' } }),
      line(1, 2, 'CAR', { edit: { sessionId: 's', afterSampleId: 'b', toSampleId: 'c' } }),
    ])
    expect(editable[0]!.edit).toEqual({ sessionId: 's', afterSampleId: 'a', toSampleId: 'c' })
    const mixed = buildModeRuns([
      line(0, 1, 'CAR', { edit: { sessionId: 's', afterSampleId: 'a', toSampleId: 'b' } }),
      line(1, 2, 'CAR'),
    ])
    expect(mixed).toHaveLength(2)
    expect(mixed.map((run) => run.edit)).toEqual([{ sessionId: 's', afterSampleId: 'a', toSampleId: 'b' }, null])
  })
})

describe('placeModeBadges', () => {
  it('places a badge halfway along the run', () => {
    const [badge] = placeModeBadges(buildModeRuns([{ coordinates: [[0, 0], [0, 0.1], [0, 0.4]], travelMode: 'BIKE' }]), project)
    expect(badge!.coordinate[1]).toBeCloseTo(0.2)
  })

  it('skips runs shorter than 80 px', () => {
    expect(placeModeBadges(buildModeRuns([line(0, 0.079, 'WALK')]), project)).toHaveLength(0)
    expect(placeModeBadges(buildModeRuns([line(0, 0.081, 'WALK')]), project)).toHaveLength(1)
  })

  it('keeps badges 48 px apart, earlier runs winning', () => {
    const runs = buildModeRuns([line(0, 0.1, 'CAR'), line(0.1, 0.18, 'WALK'), line(0.18, 0.4, 'BIKE')])
    // Badges at 50, 140 and 290 px: the walk is 90 px from the car, so all fit.
    expect(placeModeBadges(runs, project).map((badge) => badge.run.travelMode)).toEqual(['CAR', 'WALK', 'BIKE'])
    const crowded = buildModeRuns([line(0, 0.1, 'CAR'), { coordinates: [[0.001, 0.0], [0.001, 0.1]], travelMode: 'WALK' }])
    expect(placeModeBadges(crowded, project).map((badge) => badge.run.travelMode)).toEqual(['CAR'])
  })

  it('keeps clear of post markers', () => {
    const runs = buildModeRuns([line(0, 0.1, 'CAR')])
    expect(placeModeBadges(runs, project, [{ x: 60, y: 0 }])).toHaveLength(0)
    expect(placeModeBadges(runs, project, [{ x: 200, y: 0 }])).toHaveLength(1)
  })
})

describe('modeBadgeHtml', () => {
  it('labels the badge and marks it for tests', () => {
    const [run] = buildModeRuns([line(0, 1, 'TRAIN', { visibleToMembersOnly: true })])
    const html = modeBadgeHtml(run!)
    expect(html).toContain('data-travel-mode="TRAIN"')
    expect(html).toContain('data-members-only="true"')
    expect(html).toContain('aria-label="Train"')
    expect(html).toContain('data-editable="false"')
    expect(html).toContain('<svg')
  })
})
