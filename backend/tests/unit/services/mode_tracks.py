"""Synthetic GPS tracks for transport mode detection tests.

Realistic rather than perfect: position noise, jittered intervals, and
optionally dropouts, outliers, repeated positions, Doppler speeds and activity
hints. Never use real recordings here.
"""

from __future__ import annotations

import math
import random
import uuid
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone

from services.gps.mode_inference import ModePoint, infer_travel_modes

START = datetime(2026, 10, 19, 8, 0, tzinfo=timezone.utc)
METERS_PER_DEGREE = 111_320
NOISE_TAU_S = 300

# interval (s), typical accuracy (m), share of fixes with Doppler
PRESETS = {
    'max': (10, 10, 0.5),
    'high': (360, 15, 0.5),
    'balanced': (600, 100, 0.0),
    'light': (900, 500, 0.0),
    'ultra': (3600, 500, 0.0),
}


@dataclass(frozen=True)
class Leg:
    seconds: float
    speed: float  # m/s; 0 is standing still
    activity: str | None = None  # the phone's hint; derived from speed if None
    zigzag: float = 0.0  # metres of sideways switchback


def _value(mode) -> str:
    return getattr(mode, 'value', mode)


def _activity(speed: float) -> str:
    if speed == 0:
        return 'STILL'
    if speed < 2.6:
        return 'FOOT'
    if speed < 8:
        return 'BIKE'
    return 'VEHICLE'


@dataclass
class Track:
    points: list[ModePoint]
    times: list[float]  # seconds since START, per point
    legs: list[tuple[float, float]]  # (start, end) seconds of each leg

    def modes(self, *, closed: bool = True) -> list[str]:
        changed = infer_travel_modes(self.points, is_closed=closed)
        return [_value(changed.get(point.id, point.travel_mode)) for point in self.points]

    def between(self, modes: list[str], start: float, end: float) -> list[str]:
        return [mode for t, mode in zip(self.times, modes, strict=True) if start < t <= end]

    def leg_modes(self, modes: list[str], leg: int, margin: float = 0) -> list[str]:
        start, end = self.legs[leg]
        return self.between(modes, start + margin, end - margin)


def make_track(
    legs: list[Leg | tuple],
    *,
    fix_every: float | None = None,
    accuracy: float | None = None,
    seed: int = 1,
    dropout: float = 0.0,
    outliers: int = 0,
    repeats: int = 0,
    doppler: float | None = None,
    preset: str | None = None,
    hints: bool = False,
    hint_lag: float = 30.0,
) -> Track:
    """A noisy track along ``legs`` of ``(seconds, speed_mps)``."""
    rng = random.Random(seed)
    legs = [leg if isinstance(leg, Leg) else Leg(*leg) for leg in legs]
    if preset is not None:
        interval, typical, doppler_share = PRESETS[preset]
        fix_every = fix_every or interval
        accuracy = accuracy or typical
        doppler = doppler if doppler is not None else doppler_share
    fix_every = fix_every or 15
    accuracy = accuracy or 15
    doppler = doppler or 0.0

    bounds: list[tuple[float, float]] = []
    t = 0.0
    for leg in legs:
        bounds.append((t, t + leg.seconds))
        t += leg.seconds
    total = t

    def state(at: float) -> tuple[float, float, Leg]:
        """True east/north metres and the leg at a time."""
        east = north = 0.0
        for leg, (start, end) in zip(legs, bounds, strict=True):
            heading = math.radians(30)
            span = min(at, end) - start
            if span <= 0:
                break
            east += leg.speed * span * math.sin(heading)
            north += leg.speed * span * math.cos(heading)
            if leg.zigzag:
                north += leg.zigzag * math.sin(span / 60 * math.pi)
            if at <= end:
                return east, north, leg
        return east, north, legs[-1]

    times: list[float] = []
    t = 0.0
    while t <= total:
        if not times or rng.random() >= dropout:
            times.append(t)
        t += fix_every * rng.uniform(0.8, 1.2)

    rows: list[dict] = []
    # GNSS error wanders rather than jumping independently on every fix: an
    # Ornstein-Uhlenbeck process with sigma = accuracy / 2 per axis while
    # moving (accuracy / 4 at rest) and a correlation time of NOISE_TAU_S.
    # Sparse fixes are effectively independent.
    error_east = rng.gauss(0, accuracy / 2)
    error_north = rng.gauss(0, accuracy / 2)
    previous_at = 0.0
    for at in times:
        east, north, leg = state(at)
        reported = accuracy * rng.uniform(0.8, 1.2)
        keep = math.exp(-(at - previous_at) / NOISE_TAU_S)
        # At rest the fused provider barely wanders (Doppler 0.07-0.09 m/s in
        # the owner's data); the recorder's anchor radius relies on that.
        sigma = accuracy / (4 if leg.speed == 0 else 2)
        spread = sigma * math.sqrt(1 - keep * keep)
        error_east = keep * error_east + rng.gauss(0, spread)
        error_north = keep * error_north + rng.gauss(0, spread)
        previous_at = at
        east += error_east
        north += error_north
        speed = None
        if rng.random() < doppler:
            speed = rng.uniform(0.5, 0.9) if leg.speed == 0 else abs(leg.speed + rng.gauss(0, 0.3))
        rows.append({'t': at, 'east': east, 'north': north, 'accuracy': reported, 'speed': speed})
    for _ in range(outliers):
        row = rows[rng.randrange(1, len(rows) - 1)]
        row['east'] += 300 * rng.choice((-1, 1))
        row['accuracy'] = max(row['accuracy'], 30)
    for _ in range(repeats):
        k = rng.randrange(1, len(rows))
        rows[k]['east'], rows[k]['north'] = rows[k - 1]['east'], rows[k - 1]['north']

    def hint_for(previous: float, at: float) -> str | None:
        # The moving activity over the hop, seen hint_lag late; still time ignored.
        covered: dict[str, float] = {}
        step = max(1.0, (at - previous) / 50)
        moment = previous
        while moment < at:
            _, _, leg = state(max(0.0, moment - hint_lag))
            activity = leg.activity or _activity(abs(leg.speed))
            covered[activity] = covered.get(activity, 0) + step
            moment += step
        moving = {key: value for key, value in covered.items() if key != 'STILL'}
        if not moving:
            return 'STILL'
        best = max(moving, key=lambda key: moving[key])
        return best if moving[best] >= 0.8 * sum(moving.values()) else None

    points: list[ModePoint] = []
    for k, row in enumerate(rows):
        points.append(
            ModePoint(
                id=uuid.UUID(int=k + 1),
                recorded_at=START + timedelta(seconds=row['t']),
                latitude=52.0 + row['north'] / METERS_PER_DEGREE,
                longitude=5.0 + row['east'] / (METERS_PER_DEGREE * math.cos(math.radians(52))),
                accuracy_meters=row['accuracy'],
                speed_mps=row['speed'],
                activity=hint_for(rows[k - 1]['t'], row['t']) if hints and k else None,
                travel_mode='UNKNOWN',
                travel_mode_source='AUTO',
            )
        )
    return Track(points=points, times=[row['t'] for row in rows], legs=bounds)


def with_points(track: Track, points: list[ModePoint], times: list[float]) -> Track:
    return Track(points=points, times=times, legs=track.legs)


def point_at(track: Track, index: int, **changes) -> ModePoint:
    return replace(track.points[index], **changes)
