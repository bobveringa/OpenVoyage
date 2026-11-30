"""Transport mode detection on synthetic, noisy tracks (plan section 2)."""

from __future__ import annotations

import uuid
from collections import Counter
from dataclasses import replace
from datetime import timedelta

import pytest

from services.gps import mode_inference
from services.gps.mode_inference import ModePoint, infer_travel_modes
from unit.services.mode_tracks import START, Leg, Track, make_track

pytestmark = pytest.mark.unit

KMH = 1 / 3.6
# The 2-minute speed window still sees the movement this close to a change.
WINDOW_MARGIN = mode_inference.WINDOW_S


def share(modes: list[str], mode: str) -> float:
    return modes.count(mode) / len(modes) if modes else 0.0


def runs(modes: list[str]) -> list[str]:
    """The sequence of distinct modes, ignoring UNKNOWN."""
    out: list[str] = []
    for mode in modes:
        if mode != 'UNKNOWN' and (not out or out[-1] != mode):
            out.append(mode)
    return out


def stretches(modes: list[str]) -> list[str]:
    """Consecutive equal modes collapsed, UNKNOWN included; the first fix skipped."""
    out: list[str] = []
    for mode in modes[1:]:
        if not out or out[-1] != mode:
            out.append(mode)
    return out


def walk_drive_walk(preset: str, seed: int = 1, **options) -> Track:
    return make_track(
        [(600, 5 * KMH), (2400, 90 * KMH), (900, 5 * KMH)], preset=preset, seed=seed, **options
    )


# ---------------------------------------------------------------------------
# Basics
# ---------------------------------------------------------------------------
@pytest.mark.parametrize('seed', [1, 2, 3])
def test_basic_bands(seed):
    walk = make_track([(1200, 5 * KMH)], seed=seed)
    assert share(walk.modes()[1:], 'WALK') >= 0.9
    bike = make_track([(1200, 16 * KMH)], seed=seed)
    assert share(bike.modes()[1:], 'BIKE') >= 0.9
    motorway = make_track([(1500, 100 * KMH)], seed=seed)
    assert share(motorway.modes()[1:], 'CAR') >= 0.95


def test_the_confirmed_train_leg_is_car_and_nothing_is_train():
    # 19 Oct: 28 km at about 95 km/h median, rebuilt synthetically.
    track = make_track([(300, 4 * KMH), (1060, 95 * KMH), (300, 4 * KMH)], doppler=0.5)
    modes = track.modes()
    assert share(track.leg_modes(modes, 1, margin=60), 'CAR') >= 0.95
    assert 'TRAIN' not in modes


def test_a_single_spike_inside_a_drive_stays_car():
    track = make_track([(1200, 48 * KMH)], seed=4)
    points = list(track.points)
    k = len(points) // 2
    # 190 km/h out and back: one fix 400 m off the line.
    points[k] = replace(points[k], latitude=points[k].latitude + 400 / 111_320)
    modes = Track(points, track.times, track.legs).modes()
    assert share(modes[1:], 'CAR') >= 0.95
    assert modes[k] == 'CAR'


def test_a_high_speed_train_is_car_never_flight():
    track = make_track([(1200, 300 * KMH)], doppler=0.5)
    modes = track.modes()
    assert 'FLIGHT' not in modes
    assert share(modes[1:], 'CAR') >= 0.95


def test_in_air_fixes_after_a_long_gap_are_flight():
    track = make_track([(600, 4 * KMH), (90 * 60, 0), (40 * 60, 250)], fix_every=30)
    # No fixes during the gap: the phone was off.
    gap_start, gap_end = track.legs[1]
    keep = [k for k, t in enumerate(track.times) if not gap_start < t < gap_end]
    points = [track.points[k] for k in keep]
    times = [track.times[k] for k in keep]
    modes = Track(points, times, track.legs).modes()
    first_after_gap = next(k for k, t in enumerate(times) if t >= gap_end)
    assert modes[first_after_gap] == 'UNKNOWN'
    assert share(modes[first_after_gap + 1 :], 'FLIGHT') >= 0.9


def test_a_minute_of_metro_inside_slow_walking_is_not_merged_into_walk():
    track = make_track([(900, 3 * KMH), (60, 35 * KMH), (900, 3 * KMH)], fix_every=10, accuracy=10, doppler=0.5)
    modes = track.modes()
    assert 'WALK' not in track.leg_modes(modes, 1, margin=15)


def test_a_drive_slowing_before_parking_is_one_car_stretch():
    track = make_track([(1500, 60 * KMH), (240, 17 * KMH), (300, 0)], doppler=0.5)
    modes = track.modes()
    assert 'BIKE' not in modes
    drive = track.between(modes, 0, track.legs[1][1])
    assert runs(drive) == ['CAR']
    # Known limitation on dense data: hops parked within half a still window
    # of the drive see it, so the parked phone shows a short slow WALK.
    assert set(track.leg_modes(modes, 2, margin=30)) <= {'WALK', 'UNKNOWN'}


def _stop_and_go(moving: float, stopped: float, speed_kmh: float, minutes: float = 18) -> list:
    legs: list = []
    while sum(leg[0] for leg in legs) < minutes * 60:
        legs += [(stopped, 0), (moving, speed_kmh * KMH)]
    return legs


@pytest.mark.parametrize('seed', [1, 2])
def test_stop_and_go_straight_into_a_motorway_is_one_car_stretch(seed):
    # 18 min crawling (bursts of 12 km/h, 20 s stops) reads as BIKE, which
    # touches the motorway with no stop where they meet: rule 5.1c makes it CAR.
    track = make_track(_stop_and_go(40, 20, 12) + [(1500, 110 * KMH)], fix_every=10, accuracy=10,
                       doppler=0.5, seed=seed)
    modes = track.modes()
    assert 'BIKE' not in modes and 'WALK' not in modes
    assert runs(modes) == ['CAR']


def test_crawling_at_walking_pace_in_a_jam_shows_as_walk():
    # The known miss "crawling in a jam for 3+ min": averaging walking pace
    # with long stops, it looks like a walk with no stop to absorb.
    track = make_track(_stop_and_go(20, 50, 25) + [(1500, 110 * KMH)], fix_every=10, accuracy=10, doppler=0.5)
    assert runs(track.modes()) == ['WALK', 'CAR']


def test_a_ride_after_a_two_minute_stop_next_to_the_car_is_bike():
    track = make_track([(1200, 80 * KMH), (120, 0), (25 * 60, 18 * KMH)], fix_every=10, accuracy=8)
    modes = track.modes()
    assert share(track.leg_modes(modes, 2, margin=60), 'BIKE') >= 0.9
    assert share(track.leg_modes(modes, 0, margin=60), 'CAR') >= 0.9


def test_a_ride_after_a_thirty_second_stop_shows_as_car():
    # The known miss: no stop long enough to separate car and bike.
    track = make_track([(1200, 80 * KMH), (30, 0), (25 * 60, 18 * KMH)], fix_every=10, accuracy=8)
    modes = track.modes()
    assert share(track.leg_modes(modes, 2, margin=60), 'CAR') >= 0.9


def test_coarse_fixes_jumping_during_a_walk_stay_one_walk():
    track = make_track([(1800, 5 * KMH)], fix_every=60, accuracy=20, seed=3)
    points = list(track.points)
    k = len(points) // 2
    # One 60 s hop of 450 m between two fixes of +-300 m.
    points[k] = replace(points[k], latitude=points[k].latitude + 450 / 111_320, accuracy_meters=300)
    points[k + 1] = replace(points[k + 1], accuracy_meters=300)
    modes = Track(points, track.times, track.legs).modes()
    assert runs(modes) == ['WALK']


def test_a_short_sparse_drive_between_walks_stays_car():
    # 10-minute fixes on a walk, one 6-minute hop at 40 km/h, then walking on.
    def fix(k: int, seconds: float, north: float) -> ModePoint:
        return ModePoint(uuid.UUID(int=k + 1), START + timedelta(seconds=seconds), 52.0 + north / 111_320, 5.0,
                         15, None, None, 'UNKNOWN', 'AUTO')

    points, t, north = [], 0.0, 0.0
    for _ in range(4):
        points.append(fix(len(points), t, north))
        t, north = t + 600, north + 600 * 5 * KMH
    points.append(fix(len(points), t, north))
    t, north = t + 360, north + 360 * 40 * KMH  # the drive
    points.append(fix(len(points), t, north))
    drive = points[-1].id
    for _ in range(4):
        t, north = t + 600, north + 600 * 5 * KMH
        points.append(fix(len(points), t, north))
    changed = infer_travel_modes(points, is_closed=True)
    assert changed[drive] == 'CAR'
    assert [changed.get(point.id) for point in points[1:5]] == ['WALK'] * 4


def test_a_flight_as_the_phone_sees_it_has_no_flight_or_car():
    # Walking at the departure airport, a 2 h gap, a fix 900 km away, walking there.
    before = make_track([(900, 4 * KMH)], seed=1)
    after = make_track([(900, 4 * KMH)], seed=2)
    offset = before.times[-1] + 7200
    points = list(before.points) + [
        replace(point, id=uuid.UUID(int=10_000 + k), latitude=point.latitude + 8.1,
                recorded_at=point.recorded_at + timedelta(seconds=offset))
        for k, point in enumerate(after.points)
    ]
    times = list(before.times) + [t + offset for t in after.times]
    modes = Track(points, times, []).modes()
    arrival = len(before.points)
    assert modes[arrival] == 'UNKNOWN'
    assert 'FLIGHT' not in modes and 'CAR' not in modes
    assert share(modes[1:arrival], 'WALK') >= 0.9
    assert share(modes[arrival + 1 :], 'WALK') >= 0.9


def test_the_first_fix_is_always_unknown():
    for seed in range(1, 4):
        track = make_track([(60, 100 * KMH), (1200, 5 * KMH)], seed=seed)
        assert track.modes()[0] == 'UNKNOWN'


def test_merging_takes_the_longer_neighbour_by_time_not_fixes():
    from services.gps.mode_inference import BIKE, STILL, WALK, _Hop, _resolve

    def hops(band, count, duration, distance):
        return [_Hop(end=0, duration=duration, distance=distance, band=band, user=False) for _ in range(count)]

    # A 30-minute stop of 2 sparse hops, a 1-minute "ride" (short), and a
    # 4-minute walk of 20 dense hops: the short run joins the longer stop.
    stretch = hops(STILL, 2, 900, 0) + hops(BIKE, 1, 60, 200) + hops(WALK, 20, 12, 15)
    assert _resolve(stretch, leg=[])[2] == STILL
    # The result doesn't depend on the order of the stretch.
    assert _resolve(list(reversed(stretch)), leg=[])[20] == STILL


def test_a_traffic_light_inside_a_drive_stays_car():
    track = make_track([(900, 50 * KMH), (120, 0), (900, 50 * KMH)], doppler=0.5)
    assert runs(track.modes()) == ['CAR']


@pytest.mark.parametrize('seed', [1, 2, 3])
def test_walk_blips_at_the_edges_of_a_stop_are_absorbed(seed):
    track = make_track([(600, 4 * KMH), (1500, 0), (600, 4 * KMH)], fix_every=15, accuracy=20, seed=seed)
    modes = track.modes()
    assert stretches(modes) == ['WALK', 'UNKNOWN', 'WALK']
    # Hops within half a still window of the edges see the walk; the rest of
    # the stop has no icon and no walk islands.
    middle = track.leg_modes(modes, 1, margin=mode_inference.STILL_WINDOW_S / 2 + 60)
    assert middle and set(middle) == {'UNKNOWN'}


def test_user_samples_are_never_returned_and_split_stretches():
    track = make_track([(1200, 5 * KMH), (1200, 90 * KMH)])
    middle = len(track.points) // 2
    points = [
        replace(point, travel_mode='TRAIN', travel_mode_source='USER') if k == middle else point
        for k, point in enumerate(track.points)
    ]
    changed = infer_travel_modes(points, is_closed=True)
    assert points[middle].id not in changed
    assert all(points[k].id not in changed for k in range(len(points)) if points[k].travel_mode_source == 'USER')


def test_an_open_session_leaves_the_last_five_minutes_alone():
    track = make_track([(1800, 5 * KMH)])
    changed = infer_travel_modes(track.points, is_closed=False)
    newest = track.points[-1].recorded_at
    for point in track.points:
        if (newest - point.recorded_at).total_seconds() <= 300:
            assert point.id not in changed
    assert any(mode == 'WALK' for mode in changed.values())
    closed = infer_travel_modes(track.points, is_closed=True)
    assert closed[track.points[-1].id] == 'WALK'


def test_only_changed_samples_are_returned():
    track = make_track([(1200, 5 * KMH)])
    first = infer_travel_modes(track.points, is_closed=True)
    again = [replace(point, travel_mode=getattr(first.get(point.id), 'value', point.travel_mode)) for point in track.points]
    assert infer_travel_modes(again, is_closed=True) == {}


# ---------------------------------------------------------------------------
# Doppler and BIKE
# ---------------------------------------------------------------------------
@pytest.mark.parametrize('seed', [1, 2, 3])
def test_city_driving_on_ten_minute_fixes_is_never_bike(seed):
    track = make_track([(3600, 20 * KMH)], fix_every=600, accuracy=30, seed=seed)
    assert 'BIKE' not in track.modes()


def test_a_bike_ride_on_ten_minute_fixes_gets_no_icon():
    track = make_track([(1800, 16 * KMH)], fix_every=600, accuracy=30)
    assert set(track.modes()) == {'UNKNOWN'}


def test_doppler_overrules_positions_that_look_like_walking():
    track = make_track([(900, 1.5)], fix_every=10, accuracy=10, doppler=1.0, seed=2)
    points = [replace(point, speed_mps=25 * KMH) for point in track.points]
    modes = Track(points, track.times, track.legs).modes()
    assert 'WALK' not in modes


def test_doppler_noise_on_a_parked_phone_is_not_walking():
    track = make_track([(1800, 0)], fix_every=10, accuracy=10, doppler=1.0)
    assert set(track.modes()) == {'UNKNOWN'}


# ---------------------------------------------------------------------------
# Sampling presets (walk 10 min -> drive 40 min -> walk 15 min)
# ---------------------------------------------------------------------------
def test_max_detail_finds_all_three_within_a_minute():
    track = walk_drive_walk('max')
    modes = track.modes()
    assert runs(modes) == ['WALK', 'CAR', 'WALK']
    for leg, mode in enumerate(['WALK', 'CAR', 'WALK']):
        assert share(track.leg_modes(modes, leg, margin=60), mode) >= 0.95


@pytest.mark.parametrize('seed', [1, 2, 3, 4])
def test_high_never_shows_a_mixed_hop_as_bike(seed):
    track = walk_drive_walk('high', seed=seed)
    modes = track.modes()
    assert 'BIKE' not in modes
    assert share(track.leg_modes(modes, 1, margin=400), 'CAR') >= 0.9


@pytest.mark.parametrize('seed', [1, 2, 3, 4])
def test_balanced_finds_the_drive_and_leaves_mixed_hops_alone(seed):
    track = walk_drive_walk('balanced', seed=seed)
    modes = track.modes()
    assert 'BIKE' not in modes
    drive = track.leg_modes(modes, 1, margin=600)
    assert drive and share(drive, 'CAR') >= 0.9
    for k, t in enumerate(track.times[1:], start=1):
        previous = track.times[k - 1]
        for start, end in (track.legs[1], track.legs[2]):
            if previous < start < t:
                # A hop that mixes walking and driving.
                assert modes[k] in ('UNKNOWN', 'CAR')


def test_balanced_doppler_after_a_mixed_hop_makes_it_uncertain():
    track = walk_drive_walk('balanced', seed=2)
    drive_start = track.legs[1][0]
    k = next(k for k, t in enumerate(track.times) if t > drive_start)
    points = list(track.points)
    points[k] = replace(points[k], speed_mps=25.0)
    modes = Track(points, track.times, track.legs).modes()
    assert modes[k] in ('UNKNOWN', 'CAR')
    assert modes[k] != 'BIKE'


@pytest.mark.parametrize('seed', [1, 2, 3])
def test_light_finds_the_drive_and_shows_no_wrong_icons(seed):
    track = make_track([(1800, 5 * KMH), (3600, 90 * KMH), (1800, 5 * KMH)], preset='light', seed=seed)
    modes = track.modes()
    assert 'BIKE' not in modes
    assert 'CAR' in track.leg_modes(modes, 1, margin=900)
    # Network fixes usually make a walk uncertain; a walk is never shown as a drive.
    for leg in (0, 2):
        assert set(track.leg_modes(modes, leg, margin=900)) <= {'UNKNOWN', 'WALK'}


def test_ultra_light_gives_no_icons():
    track = make_track([(3 * 3600, 5 * KMH), (3 * 3600, 90 * KMH)], preset='ultra')
    assert set(track.modes()) == {'UNKNOWN'}


@pytest.mark.parametrize('gap,split', [(19 * 60, False), (21 * 60, True)])
def test_a_long_hop_splits_a_drive_only_beyond_twenty_minutes(gap, split):
    track = make_track([(1200, 90 * KMH), (gap, 90 * KMH), (1200, 90 * KMH)], fix_every=30, doppler=0.5)
    start, end = track.legs[1]
    keep = [k for k, t in enumerate(track.times) if not start < t < end]
    points = [track.points[k] for k in keep]
    times = [track.times[k] for k in keep]
    modes = Track(points, times, track.legs).modes()
    after_gap = next(k for k, t in enumerate(times) if t >= end)
    assert modes[after_gap] == ('UNKNOWN' if split else 'CAR')
    assert share(modes[1:after_gap], 'CAR') >= 0.9
    assert share(modes[after_gap + 1 :], 'CAR') >= 0.9


# ---------------------------------------------------------------------------
# Hiking
# ---------------------------------------------------------------------------
@pytest.mark.parametrize('accuracy', [20, 70])
def test_slow_uphill_hiking_is_walk(accuracy):
    track = make_track([(3600, 1 * KMH)], fix_every=10, accuracy=accuracy)
    modes = track.modes()
    assert share(modes[60:], 'WALK') >= 0.9


def test_switchbacks_are_walk():
    track = make_track([Leg(3600, 2 * KMH, zigzag=40)], fix_every=10, accuracy=15)
    assert share(track.modes()[60:], 'WALK') >= 0.9


def test_an_eight_minute_break_does_not_split_a_hike_but_lunch_does():
    short = make_track([(1800, 3 * KMH), (480, 0), (1800, 3 * KMH)], fix_every=10, accuracy=15)
    assert runs(short.modes()) == ['WALK']
    assert 'UNKNOWN' not in short.leg_modes(short.modes(), 1)
    lunch = make_track([(1800, 3 * KMH), (2400, 0), (1800, 3 * KMH)], fix_every=10, accuracy=15)
    modes = lunch.modes()
    assert 'UNKNOWN' in lunch.leg_modes(modes, 1, margin=120)
    assert share(lunch.leg_modes(modes, 0, margin=60), 'WALK') >= 0.9
    assert share(lunch.leg_modes(modes, 2, margin=60), 'WALK') >= 0.9


def test_a_viewpoint_out_and_back_on_ten_minute_fixes_is_not_a_spike():
    track = make_track([(600, 4 * KMH), (600, -4 * KMH)], fix_every=600, accuracy=10)
    points = track.points[:3]
    assert len(points) == 3
    evidence = mode_inference._evidence(list(points))
    assert len(evidence) == 3


def test_trail_running_shows_as_bike():
    # The known miss; change it if the bands change.
    track = make_track([(1800, 11 * KMH)], fix_every=10, accuracy=10)
    assert share(track.modes()[1:], 'BIKE') >= 0.9


# ---------------------------------------------------------------------------
# Poor reception
# ---------------------------------------------------------------------------
def test_a_tunnel_of_repeated_positions_is_one_car_stretch():
    track = make_track([(1200, 80 * KMH)], fix_every=10, accuracy=10)
    points = list(track.points)
    k0 = len(points) // 3
    for k in range(k0 + 1, k0 + 24):  # 4 minutes of the last position
        points[k] = replace(points[k], latitude=points[k0].latitude, longitude=points[k0].longitude)
    modes = Track(points, track.times, track.legs).modes()
    assert runs(modes) == ['CAR']
    assert 'UNKNOWN' not in modes[1:]


@pytest.mark.parametrize('gap,stretches', [(15 * 60, 1), (25 * 60, 2)])
def test_a_dead_zone_splits_a_drive_only_when_long(gap, stretches):
    track = make_track([(1200, 80 * KMH), (gap, 80 * KMH), (1200, 80 * KMH)], fix_every=15)
    start, end = track.legs[1]
    keep = [k for k, t in enumerate(track.times) if not start < t < end]
    modes = Track([track.points[k] for k in keep], [track.times[k] for k in keep], track.legs).modes()
    assert runs(modes) == ['CAR']
    assert modes[1:].count('UNKNOWN') == stretches - 1


def test_multipath_in_a_cafe_is_no_icon():
    track = make_track([(1800, 0)], fix_every=15, accuracy=15)
    points = list(track.points)
    k = len(points) // 2
    points[k] = replace(points[k], latitude=points[k].latitude + 200 / 111_320)
    modes = Track(points, track.times, track.legs).modes()
    assert set(modes) == {'UNKNOWN'}


def test_a_rescued_coarse_fix_inside_a_drive_stays_car():
    track = make_track([(3600, 80 * KMH)], fix_every=600, accuracy=30, seed=2)
    points = list(track.points)
    k = len(points) // 2
    points[k] = replace(points[k], latitude=points[k].latitude + 400 / 111_320, accuracy_meters=500)
    modes = Track(points, track.times, track.legs).modes()
    assert runs(modes) == ['CAR']


def test_overnight_cell_fixes_give_no_icon():
    track = make_track([(10 * 3600, 0)], fix_every=900, accuracy=1000, seed=3)
    points = list(track.points)
    for k in (10, 25):
        points[k] = replace(points[k], latitude=points[k].latitude + 2000 / 111_320)
    modes = Track(points, track.times, track.legs).modes()
    assert set(modes) == {'UNKNOWN'}


def test_station_stops_do_not_split_a_train_but_a_long_stop_does():
    legs = []
    for stop in (60, 120, 180, 90, 240, 60, 120, 300):
        legs += [(600, 100 * KMH), (stop, 0)]
    legs.append((600, 100 * KMH))
    track = make_track(legs, fix_every=15, doppler=0.5)
    modes = track.modes()
    assert 'BIKE' not in modes
    for leg in range(0, len(legs), 2):
        assert share(track.leg_modes(modes, leg, margin=60), 'CAR') >= 0.95
    # Stops of up to 4 minutes don't split the train.
    assert runs(track.between(modes, 0, track.legs[14][0])) == ['CAR']
    # Known limitation on dense data: a 5-minute stop shows a short WALK,
    # because the still window reaches the moving train on both sides.
    assert 'BIKE' not in track.leg_modes(modes, 15)
    assert 'WALK' in track.leg_modes(modes, 15)

    split = make_track([(600, 100 * KMH), (900, 0), (600, 100 * KMH)], fix_every=15, doppler=0.5)
    modes = split.modes()
    stop = split.leg_modes(modes, 1, margin=WINDOW_MARGIN)
    # A 15-minute stop splits it; for the same reason the stop shows WALK
    # rather than no icon.
    assert 'CAR' not in stop
    assert runs(modes) == ['CAR', 'WALK', 'CAR']


# ---------------------------------------------------------------------------
# Activity hints (step 3b)
# ---------------------------------------------------------------------------
@pytest.fixture
def hints_on(monkeypatch):
    monkeypatch.setattr(mode_inference, 'ACTIVITY_HINTS_ENABLED', True)


GOLDEN = [
    dict(legs=[(600, 5 * KMH), (2400, 90 * KMH), (900, 5 * KMH)], preset='balanced'),
    dict(legs=[(600, 5 * KMH), (2400, 90 * KMH), (900, 5 * KMH)], preset='max'),
    dict(legs=[(1200, 80 * KMH), (120, 0), (25 * 60, 18 * KMH)], fix_every=10, accuracy=8),
    dict(legs=[(1800, 16 * KMH)], fix_every=600, accuracy=30),
    dict(legs=[(3600, 1 * KMH)], fix_every=10, accuracy=70),
]


@pytest.mark.parametrize('case', GOLDEN)
def test_without_hints_the_result_is_unchanged(case, monkeypatch):
    track = make_track(case.pop('legs'), **case)
    baseline = track.modes()
    monkeypatch.setattr(mode_inference, 'ACTIVITY_HINTS_ENABLED', True)
    assert track.modes() == baseline


def test_the_hint_switch_is_off_until_its_gate_passes():
    assert mode_inference.ACTIVITY_HINTS_ENABLED is False


def _single_sparse_hop(activity: str | None, still: float, moving: float, speed: float) -> list[ModePoint]:
    """Two fixes: `still` seconds parked, then `moving` seconds at `speed`."""
    base = ModePoint(uuid.UUID(int=1), START, 52.0, 5.0, 20, None, None, 'UNKNOWN', 'AUTO')
    distance = speed * moving
    return [
        base,
        replace(base, id=uuid.UUID(int=2), recorded_at=START + timedelta(seconds=still + moving),
                latitude=52.0 + distance / 111_320, activity=activity),
    ]


def test_hint_vehicle_turns_a_parked_then_driving_hop_into_car(monkeypatch):
    # Balanced: one hop of 8 minutes parked plus 2 minutes driving averages
    # 3 m/s. Without a hint that's a sparse BIKE average: no icon.
    points = _single_sparse_hop('VEHICLE', still=480, moving=120, speed=15)
    assert infer_travel_modes(points, is_closed=True).get(points[1].id) is None
    monkeypatch.setattr(mode_inference, 'ACTIVITY_HINTS_ENABLED', True)
    assert infer_travel_modes(points, is_closed=True)[points[1].id] == 'CAR'


def test_hint_bike_shows_a_sparse_ride(hints_on):
    track = make_track([(1800, 16 * KMH)], fix_every=600, accuracy=30, hints=True)
    assert 'BIKE' in track.modes()


def test_without_hints_a_sparse_ride_has_no_icon():
    track = make_track([(1800, 16 * KMH)], fix_every=600, accuracy=30, hints=True)
    assert set(track.modes()) == {'UNKNOWN'}


def test_hint_vehicle_makes_sparse_city_driving_car(hints_on):
    track = make_track([Leg(3600, 20 * KMH, activity='VEHICLE')], fix_every=600, accuracy=30, hints=True, seed=2)
    modes = track.modes()
    assert 'BIKE' not in modes and 'CAR' in modes


def test_hint_bike_keeps_slow_cycling_bike(hints_on):
    track = make_track([Leg(1800, 9 * KMH, activity='BIKE')], fix_every=15, accuracy=10, hints=True)
    assert share(track.modes()[10:], 'BIKE') >= 0.9


def test_hint_foot_turns_trail_running_into_walk(hints_on):
    track = make_track([Leg(1800, 11 * KMH, activity='FOOT')], fix_every=15, accuracy=10, hints=True)
    assert share(track.modes()[10:], 'WALK') >= 0.9


def test_speed_wins_over_hints_above_the_bike_band(hints_on):
    foot = make_track([Leg(1200, 120 * KMH, activity='FOOT')], fix_every=15, hints=True)
    assert share(foot.modes()[10:], 'CAR') >= 0.95
    bike = make_track([Leg(1200, 60 * KMH, activity='BIKE')], fix_every=15, hints=True)
    assert share(bike.modes()[10:], 'CAR') >= 0.95


def test_hinted_car_to_bike_without_a_stop_is_told_apart(hints_on):
    track = make_track([(1200, 80 * KMH), (25 * 60, 18 * KMH)], fix_every=10, accuracy=8, hints=True, hint_lag=0)
    modes = track.modes()
    assert runs(modes) == ['CAR', 'BIKE']
    unhinted = make_track([(1200, 80 * KMH), (25 * 60, 18 * KMH)], fix_every=10, accuracy=8)
    assert runs(unhinted.modes()) == ['CAR']


def test_hints_never_touch_still_or_uncertain_hops():
    assert mode_inference._apply_hint(mode_inference.MOTOR, 30, 'FOOT') == mode_inference.MOTOR
    assert mode_inference._apply_hint(mode_inference.BIKE, 5.0, 'FOOT') == mode_inference.UNCERTAIN
    assert mode_inference._apply_hint(mode_inference.WALK, 1.0, 'VEHICLE') == mode_inference.MOTOR
    assert mode_inference._apply_hint(mode_inference.WALK, 1.0, 'BIKE') == mode_inference.BIKE


# ---------------------------------------------------------------------------
# Bad input
# ---------------------------------------------------------------------------
def test_bad_input_raises_nothing_and_passengers_follow_their_hop():
    track = make_track([(1200, 90 * KMH)], fix_every=15, accuracy=10, seed=6)
    points = list(track.points)
    k = len(points) // 2
    points.insert(k, replace(points[k], id=uuid.UUID(int=500)))  # same timestamp
    points.insert(k + 2, replace(points[k + 1], id=uuid.UUID(int=501),
                                 recorded_at=points[k + 1].recorded_at + timedelta(seconds=0.3)))
    points.insert(k + 4, replace(points[k + 3], id=uuid.UUID(int=502), accuracy_meters=None))
    points = [replace(point, speed_mps=None) for point in points]
    points.sort(key=lambda point: (point.recorded_at, point.id))
    changed = infer_travel_modes(points, is_closed=True)
    for passenger in (500, 501, 502):
        assert changed.get(uuid.UUID(int=passenger)) == 'CAR'


def test_empty_and_tiny_sessions():
    assert infer_travel_modes([], is_closed=True) == {}
    track = make_track([(15, 5 * KMH)])
    assert infer_travel_modes(track.points[:1], is_closed=True) == {}


def test_appending_fixes_never_changes_earlier_legs():
    track = make_track([(1800, 5 * KMH), (1800, 0), (1800, 90 * KMH)], fix_every=15)
    gap_start, gap_end = track.legs[1]
    keep = [k for k, t in enumerate(track.times) if not gap_start < t < gap_end]
    points = [track.points[k] for k in keep]
    first_leg = [point for point, k in zip(points, keep, strict=True) if track.times[k] <= gap_start]
    alone = infer_travel_modes(first_leg, is_closed=True)
    together = infer_travel_modes(points, is_closed=True)
    assert {key: together.get(key) for key in alone} == alone
    assert Counter(alone.values())['WALK'] > 0
