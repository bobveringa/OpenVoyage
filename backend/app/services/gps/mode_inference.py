"""Transport mode detection for one phone recording.

Pure: no database access, so it is unit-testable like ``derived_track``. The
unit is the *hop*, the line from one fix to the next. A hop's mode is stored on
the fix it ends at, which is how the map already draws it. When a hop can't be
pinned to one speed band it gets no mode: auto modes are public straight away,
and a missing icon is better than a wrong one.

Only ``AUTO`` samples are ever returned. ``USER`` samples are fixed: they act as
evidence and as boundaries, never as output.

The steps follow the transport mode plan (section 2); comments name them.
"""

from __future__ import annotations

import uuid
from bisect import bisect_left, bisect_right
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime
from math import asin, cos, radians, sin, sqrt
from statistics import median

from models.database.travel import TravelMode

# A longer hop says nothing about how the phone travelled (step 1).
MAX_HOP_S = 1200
# Minimum span for a speed estimate (step 3).
WINDOW_S = 120
# How far the window grows before a hop counts as still (step 3).
STILL_WINDOW_S = 600
# Anchor radius; same as MIN_MOVEMENT_METERS / ACCURACY_MOVEMENT_FACTOR in
# frontend/src/tracking/adaptive.ts. Keep them in sync.
MIN_MOVEMENT_M = 25
ACCURACY_FACTOR = 1.5
# Doppler below this is noise at rest; same as adaptive.ts.
CLEARLY_MOVING_MPS = 2.0
# Uncertainty of a median Doppler speed (step 3).
DOPPLER_U = 0.3
# An in-air run (step 5.1b): faster than any train in service.
FLIGHT_MIN_MPS = 100.0
FLIGHT_MIN_S = 300
# A real car<->bike switch has a stop this long this close to where they meet (5.1c).
SWITCH_STOP_S = 60
SWITCH_LOOK_S = 90
# Spike test only on dense data (step 0).
SPIKE_MAX_SPAN_S = 120
# Band edges.
WALK_MAX_MPS = 2.3
BIKE_MAX_MPS = 7.0
# Shorter runs are merged (step 5.1).
MIN_RUN_S = 180
MIN_RUN_M = 400
# Shorter stops inside one band don't split it (step 5.2).
STOP_ABSORB_S = 600
# The live tail of an open recording is left alone (step 7).
OPEN_TAIL_S = 300
# A FOOT hint at BIKE speed up to this is running (step 3b).
RUN_MAX_MPS = 4.5

# Step 3b: Android activity recognition hints. Switched off until hinted
# recordings have passed the evaluation gate (plan, Evaluation). With it off,
# or without hints in a recording, detection runs on speed alone.
ACTIVITY_HINTS_ENABLED = False

# Speed bands, and the activity hints (STILL, FOOT, BIKE, VEHICLE) by name.
STILL = 'STILL'
WALK = 'WALK'
BIKE = 'BIKE'
MOTOR = 'MOTOR'
FLY = 'FLY'
UNCERTAIN = 'UNCERTAIN'
MOVING = (WALK, BIKE, MOTOR)
FOOT_HINT = 'FOOT'
BIKE_HINT = 'BIKE'
VEHICLE_HINT = 'VEHICLE'

_TO_MODE = {
    STILL: TravelMode.UNKNOWN,
    UNCERTAIN: TravelMode.UNKNOWN,
    WALK: TravelMode.WALK,
    BIKE: TravelMode.BIKE,
    MOTOR: TravelMode.CAR,
    FLY: TravelMode.FLIGHT,
}

EARTH_RADIUS_M = 6_371_000


@dataclass(frozen=True, slots=True)
class ModePoint:
    """One sample of a session, in chronological order."""

    id: uuid.UUID
    recorded_at: datetime
    latitude: float
    longitude: float
    accuracy_meters: float | None
    speed_mps: float | None
    activity: str | None
    travel_mode: str
    travel_mode_source: str


@dataclass(slots=True)
class _Fix:
    """A fix that counts as evidence (step 0)."""

    index: int
    t: float
    latitude: float
    longitude: float
    accuracy: float
    speed: float | None


@dataclass(slots=True)
class _Hop:
    """The line between two consecutive evidence fixes of one leg."""

    end: int  # position of the end fix in the leg
    duration: float
    distance: float
    band: str
    user: bool
    hint: str | None = None


@dataclass(slots=True)
class _Run:
    band: str
    hops: list[int] = field(default_factory=list)
    duration: float = 0.0
    distance: float = 0.0


def distance_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    phi1, phi2 = radians(lat1), radians(lat2)
    a = (
        sin((phi2 - phi1) / 2) ** 2
        + cos(phi1) * cos(phi2) * sin(radians(lon2 - lon1) / 2) ** 2
    )
    return 2 * EARTH_RADIUS_M * asin(sqrt(min(1.0, a)))


def _fix_distance(a: _Fix, b: _Fix) -> float:
    return distance_m(a.latitude, a.longitude, b.latitude, b.longitude)


def _band_of(speed: float) -> str:
    if speed < WALK_MAX_MPS:
        return WALK
    if speed < BIKE_MAX_MPS:
        return BIKE
    return MOTOR


def infer_travel_modes(
    points: list[ModePoint],
    *,
    is_closed: bool,
) -> dict[uuid.UUID, TravelMode]:
    """Detect modes for one session's chronological points.

    Returns:
        The new mode of every ``AUTO`` sample whose mode changes.
    """
    modes = _detect(points)
    held = _open_tail(points) if not is_closed else set()
    changed: dict[uuid.UUID, TravelMode] = {}
    for position, point in enumerate(points):
        if point.travel_mode_source != 'AUTO' or position in held:
            continue
        mode = modes[position]
        if mode != point.travel_mode:
            changed[point.id] = mode
    return changed


def _open_tail(points: list[ModePoint]) -> set[int]:
    """Step 7: the newest fix and the last OPEN_TAIL_S before it keep their mode."""
    if not points:
        return set()
    newest = points[-1].recorded_at
    return {
        position
        for position, point in enumerate(points)
        if (newest - point.recorded_at).total_seconds() <= OPEN_TAIL_S
    }


def _detect(points: list[ModePoint]) -> list[TravelMode]:
    """A mode per point, before the open tail and USER samples are set aside."""
    modes = [TravelMode.UNKNOWN] * len(points)
    fixes = _evidence(points)
    if len(fixes) < 2:
        return modes

    # Step 1: hops longer than MAX_HOP_S split the session into legs.
    legs: list[list[_Fix]] = [[fixes[0]]]
    for previous, fix in zip(fixes, fixes[1:], strict=False):
        if fix.t - previous.t > MAX_HOP_S:
            legs.append([fix])
        else:
            legs[-1].append(fix)

    hop_mode: dict[int, TravelMode] = {}  # point index of a hop's end fix -> mode
    for leg in legs:
        if len(leg) < 2:
            continue
        for end, mode in _detect_leg(leg, points).items():
            hop_mode[leg[end].index] = mode

    # Step 6: passengers take the mode of the hop they sit in; points outside
    # any hop (before the first fix, inside an unresolved hop) stay UNKNOWN.
    evidence = {fix.index for fix in fixes}
    leg_starts = {leg[0].index for leg in legs}
    next_end: int | None = None
    for position in range(len(points) - 1, -1, -1):
        if position in hop_mode:
            modes[position] = hop_mode[position]
            next_end = position
        elif position in evidence:
            # A fix with no hop into it (a leg start): nothing before it in
            # this leg, so passengers before it are outside any hop.
            next_end = None if position in leg_starts else position
        elif next_end is not None:
            modes[position] = hop_mode.get(next_end, TravelMode.UNKNOWN)
    return modes


def _evidence(points: list[ModePoint]) -> list[_Fix]:
    """Step 0: the fixes that count as evidence; the rest are passengers."""
    fixes: list[_Fix] = []
    for index, point in enumerate(points):
        if point.accuracy_meters is None:
            # Editor-inserted: interpolated time, no accuracy.
            continue
        t = point.recorded_at.timestamp()
        if fixes:
            previous = fixes[-1]
            if t - previous.t < 1:
                continue
            if (point.latitude, point.longitude) == (previous.latitude, previous.longitude):
                # Some stacks repeat the last position while they have no fix.
                continue
        fixes.append(
            _Fix(
                index=index,
                t=t,
                latitude=point.latitude,
                longitude=point.longitude,
                accuracy=point.accuracy_meters,
                speed=point.speed_mps,
            )
        )
    # Spikes: out and back within SPIKE_MAX_SPAN_S, well beyond B's accuracy.
    keep = [True] * len(fixes)
    for k in range(1, len(fixes) - 1):
        a, b, c = fixes[k - 1], fixes[k], fixes[k + 1]
        if c.t - a.t > SPIKE_MAX_SPAN_S:
            continue
        ab, bc, ac = _fix_distance(a, b), _fix_distance(b, c), _fix_distance(a, c)
        if ab > 3 * b.accuracy and bc > 3 * b.accuracy and ac < 0.5 * min(ab, bc):
            keep[k] = False
    return [fix for fix, kept in zip(fixes, keep, strict=True) if kept]


def _anchored_distance(fixes: list[_Fix]) -> float:
    """Path length that ignores jitter inside the anchor radius (step 3)."""
    anchor = fixes[0]
    total = 0.0
    for fix in fixes[1:]:
        hop = _fix_distance(anchor, fix)
        if hop > max(MIN_MOVEMENT_M, ACCURACY_FACTOR * max(anchor.accuracy, fix.accuracy)):
            total += hop
            anchor = fix
    return total


def _hop_hint(leg: list[_Fix], end: int, points: list[ModePoint]) -> str | None:
    """Step 3b: the activity covering most of the hop's time, if any."""
    start_index, end_index = leg[end - 1].index, leg[end].index
    if end_index - start_index == 1:
        return points[end_index].activity
    covered: dict[str | None, float] = defaultdict(float)
    for position in range(start_index + 1, end_index + 1):
        span = (
            points[position].recorded_at - points[position - 1].recorded_at
        ).total_seconds()
        covered[points[position].activity] += max(0.0, span)
    return max(covered, key=lambda activity: covered[activity])


def _hop_band(leg: list[_Fix], end: int, hint: str | None) -> str:
    """Steps 3, 3b and 4 for the hop leg[end - 1] -> leg[end]."""
    lo, hi = end - 1, end
    turn = 0

    def span() -> float:
        return leg[hi].t - leg[lo].t

    def grow() -> bool:
        # Neighbouring hops are added alternately before and after.
        nonlocal lo, hi, turn
        for _ in range(2):
            turn ^= 1
            if turn and lo > 0:
                lo -= 1
                return True
            if not turn and hi < len(leg) - 1:
                hi += 1
                return True
        return False

    while span() < WINDOW_S and grow():
        pass
    hop_duration = leg[end].t - leg[end - 1].t
    sparse = hop_duration > WINDOW_S
    use_hint = ACTIVITY_HINTS_ENABLED and hint in (FOOT_HINT, BIKE_HINT, VEHICLE_HINT)

    # Dense data with Doppler: positions can't tell a slow car from a stroll.
    if not sparse:
        window = leg[lo : hi + 1]
        speeds = [fix.speed for fix in window if fix.speed is not None]
        if len(window) >= 3 and 2 * len(speeds) >= len(window):
            doppler = median(speeds)
            if doppler > CLEARLY_MOVING_MPS:
                band = _band_of(doppler)
                if _band_of(max(0.0, doppler - DOPPLER_U)) != band or _band_of(
                    doppler + DOPPLER_U
                ) != band:
                    return UNCERTAIN
                return _apply_hint(band, doppler, hint) if use_hint else band

    distance = _anchored_distance(leg[lo : hi + 1])
    # Grow further before calling the hop still: lets a slow hiker with poor
    # accuracy register movement.
    while distance == 0 and span() < STILL_WINDOW_S and grow():
        distance = _anchored_distance(leg[lo : hi + 1])
    if distance == 0:
        return STILL
    speed = distance / span()
    uncertainty = (leg[lo].accuracy + leg[hi].accuracy) / span()
    band = _band_of(speed)
    if _band_of(max(0.0, speed - uncertainty)) != band or _band_of(
        speed + uncertainty
    ) != band:
        return UNCERTAIN
    if use_hint:
        # The hint's row decides over the sparse BIKE and Doppler rules below.
        return _apply_hint(band, speed, hint)
    if sparse and band == BIKE:
        # A sparse BIKE average is usually city driving, or a stop plus a drive.
        return UNCERTAIN
    if sparse:
        # A mode change inside the hop: its end reports a different band.
        for fix in (leg[end - 1], leg[end]):
            if (
                fix.speed is not None
                and fix.speed > CLEARLY_MOVING_MPS
                and _band_of(fix.speed) != band
            ):
                return UNCERTAIN
    return band


def _apply_hint(band: str, speed: float, hint: str | None) -> str:
    """Step 3b: the activity hint table. Speed always wins above the BIKE band."""
    if band == MOTOR:
        return MOTOR
    if hint == VEHICLE_HINT:
        return MOTOR
    if hint == BIKE_HINT:
        return BIKE
    if hint == FOOT_HINT:
        if band == WALK:
            return WALK
        return WALK if speed <= RUN_MAX_MPS else UNCERTAIN
    return band


def _detect_leg(leg: list[_Fix], points: list[ModePoint]) -> dict[int, TravelMode]:
    """Steps 2-6 for one leg. Returns a mode per hop, keyed by its end position."""
    hops: list[_Hop] = []
    for end in range(1, len(leg)):
        user = points[leg[end].index].travel_mode_source == 'USER'
        hint = _hop_hint(leg, end, points)
        hops.append(
            _Hop(
                end=end,
                duration=leg[end].t - leg[end - 1].t,
                distance=_fix_distance(leg[end - 1], leg[end]),
                band=UNCERTAIN if user else _hop_band(leg, end, hint),
                user=user,
                hint=hint,
            )
        )

    result: dict[int, TravelMode] = {}
    # Step 2: USER hops are fixed boundaries; each stretch of AUTO hops
    # between them is resolved on its own.
    stretch: list[_Hop] = []
    for hop in [*hops, None]:
        if hop is not None and not hop.user:
            stretch.append(hop)
            continue
        if stretch:
            for item, band in zip(stretch, _resolve(stretch, leg), strict=True):
                result[item.end] = _TO_MODE[band]
            stretch = []
        if hop is not None:
            result[hop.end] = TravelMode(points[leg[hop.end].index].travel_mode)
    return result


def _merge(runs: list[_Run]) -> list[_Run]:
    merged: list[_Run] = []
    for run in runs:
        if merged and merged[-1].band == run.band:
            merged[-1].hops += run.hops
            merged[-1].duration += run.duration
            merged[-1].distance += run.distance
        else:
            merged.append(_Run(run.band, list(run.hops), run.duration, run.distance))
    return merged


def _resolve(stretch: list[_Hop], leg: list[_Fix]) -> list[str]:
    """Step 5 on one stretch of AUTO hops. Returns the final band per hop."""
    runs = _merge(
        [
            _Run(hop.band, [k], hop.duration, hop.distance)
            for k, hop in enumerate(stretch)
            if hop.band != UNCERTAIN
        ]
    )

    # 5.1 Short runs: shortest first, so the result doesn't depend on order.
    # Both limits must hold, so a minute of metro isn't merged into a walk.
    while len(runs) > 1:
        short = [
            k
            for k, run in enumerate(runs)
            if run.duration < MIN_RUN_S
            and (run.band == STILL or run.distance < MIN_RUN_M)
        ]
        if not short:
            break
        k = min(short, key=lambda index: runs[index].duration)
        neighbours = [n for n in (k - 1, k + 1) if 0 <= n < len(runs)]
        runs[k].band = runs[max(neighbours, key=lambda n: runs[n].duration)].band
        runs = _merge(runs)

    # 5.1b Flight: an in-air run.
    for run in runs:
        if (
            run.band == MOTOR
            and run.duration >= FLIGHT_MIN_S
            and run.distance / run.duration > FLIGHT_MIN_MPS
        ):
            run.band = FLY

    # 5.1c A BIKE run touching a MOTOR run is the car crawling, unless the phone
    # stood still where they meet: you can't switch without stopping.
    changed = True
    while changed:
        changed = False
        for k, run in enumerate(runs):
            if run.band != BIKE:
                continue
            for neighbour, meeting in (
                (k - 1, leg[stretch[run.hops[0]].end - 1].t),
                (k + 1, leg[stretch[run.hops[-1]].end].t),
            ):
                if not (0 <= neighbour < len(runs) and runs[neighbour].band == MOTOR):
                    continue
                if _hinted_switch(stretch, run, runs[neighbour]):
                    continue
                if _stopped_near(leg, meeting):
                    continue
                run.band = MOTOR
                changed = True
                break
        runs = _merge(runs)

    # 5.1d A dense single fast hop between two runs of one moving band is
    # coarse fixes jumping; never on sparse hops, where it's a real short drive.
    for k in range(1, len(runs) - 1):
        run = runs[k]
        if (
            len(run.hops) == 1
            and stretch[run.hops[0]].duration <= WINDOW_S
            and run.band in MOVING
            and runs[k - 1].band == runs[k + 1].band != run.band
            and runs[k - 1].band in MOVING
        ):
            run.band = runs[k - 1].band
    runs = _merge(runs)

    # 5.2 Short stops inside one band (stations, jams, breaks) don't split it.
    for k in range(1, len(runs) - 1):
        if (
            runs[k].band == STILL
            and runs[k].duration < STOP_ABSORB_S
            and runs[k - 1].band == runs[k + 1].band != STILL
        ):
            runs[k].band = runs[k - 1].band
    runs = _merge(runs)

    bands = [hop.band for hop in stretch]
    for run in runs:
        for k in run.hops:
            bands[k] = run.band

    # 5.3 Fill: an uncertain hop takes the band on both sides if they agree.
    filled = list(bands)
    for k, band in enumerate(bands):
        if band != UNCERTAIN:
            continue
        before = next((bands[i] for i in range(k - 1, -1, -1) if bands[i] != UNCERTAIN), None)
        after = next((bands[i] for i in range(k + 1, len(bands)) if bands[i] != UNCERTAIN), None)
        filled[k] = before if before is not None and before == after else UNCERTAIN
    return filled


def _hinted_switch(stretch: list[_Hop], bike: _Run, motor: _Run) -> bool:
    """Step 3b: runs that carry BIKE and VEHICLE hints already tell them apart."""
    if not ACTIVITY_HINTS_ENABLED:
        return False
    return _run_hint(stretch, bike) == BIKE_HINT and _run_hint(stretch, motor) == VEHICLE_HINT


def _run_hint(stretch: list[_Hop], run: _Run) -> str | None:
    """The hint covering most of a run's time."""
    covered: dict[str | None, float] = defaultdict(float)
    for k in run.hops:
        covered[stretch[k].hint] += stretch[k].duration
    best = max(covered, key=lambda hint: covered[hint])
    return best if covered[best] * 2 > run.duration else None


def _stopped_near(leg: list[_Fix], at: float) -> bool:
    """Whether the phone stood still SWITCH_STOP_S within SWITCH_LOOK_S of ``at``.

    Looks at the raw fixes, not the runs: short-run merging swallows stops.
    """
    times = [fix.t for fix in leg]
    near = leg[bisect_left(times, at - SWITCH_LOOK_S) : bisect_right(times, at + SWITCH_LOOK_S)]
    for i, first in enumerate(near):
        for later in near[i + 1 :]:
            if _fix_distance(first, later) > max(
                MIN_MOVEMENT_M, ACCURACY_FACTOR * max(first.accuracy, later.accuracy)
            ):
                break
            if later.t - first.t >= SWITCH_STOP_S:
                return True
    return False
