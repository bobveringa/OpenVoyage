"""Transport mode detection through the API, and the timeline's lines next to posts."""

from __future__ import annotations

import uuid
from datetime import timedelta

import pytest

from integration.api.test_tracking_timeline import (  # noqa: F401
    START,
    _auth_headers,
    _create_post,
    _end_session,
    _modes,
    _open_session,
    _timeline,
    owner,
    place,
    trip,
)
from models.database.gps_tracking import GpsTrackingSession, GpsTrackSample
from models.database.trips import TripShareLink, TripVisibility
from services.trip_access import hash_share_token
from unit.services.mode_tracks import make_track

KMH = 1 / 3.6


def _upload_track(client, api_prefix, trip_id, user, session_id, track, *, offset=0.0, mode='UNKNOWN', shift=0.0):
    """Upload a synthetic track, ``offset`` seconds after START, ``shift`` degrees north."""
    samples = [
        {
            'id': str(uuid.uuid4()),
            'recorded_at': (START + timedelta(seconds=offset + t)).isoformat(),
            'latitude': point.latitude + shift,
            'longitude': point.longitude,
            'accuracy_meters': point.accuracy_meters,
            'speed_mps': point.speed_mps,
        }
        for point, t in zip(track.points, track.times, strict=True)
    ]
    for start in range(0, len(samples), 500):
        response = client.post(
            f'{api_prefix}/trips/{trip_id}/tracking/sessions/{session_id}/samples/batch',
            headers=_auth_headers(user),
            json={'samples': samples[start : start + 500]},
        )
        assert response.status_code == 200, response.text
    if mode != 'UNKNOWN':
        response = client.patch(
            f'{api_prefix}/trips/{trip_id}/tracking/sessions/{session_id}/travel-mode',
            headers=_auth_headers(user),
            json={'from_sample_id': samples[0]['id'], 'to_sample_id': samples[-1]['id'], 'travel_mode': mode},
        )
        assert response.status_code == 200, response.text
    return [sample['id'] for sample in samples]


def _raw(client, api_prefix, trip_id, user, session_id) -> list[dict]:
    response = client.get(
        f'{api_prefix}/trips/{trip_id}/tracking/sessions/{session_id}/samples',
        headers=_auth_headers(user),
        params={'limit': 5000},
    )
    assert response.status_code == 200
    return response.json()['items']


def _recording(client, api_prefix, trip, owner, *, start=START, end_after=None):  # noqa: F811
    session_id = uuid.uuid4()
    response = client.post(
        f'{api_prefix}/trips/{trip.id}/tracking/sessions/{session_id}',
        headers=_auth_headers(owner),
        json={
            'started_at': start.isoformat(),
            'ended_at': (start + end_after).isoformat() if end_after else None,
        },
    )
    assert response.status_code == 201, response.text
    return session_id


# ---------------------------------------------------------------------------
# Detection on the write path
# ---------------------------------------------------------------------------
@pytest.mark.integration
def test_uploads_are_detected_and_user_modes_kept(client, api_prefix, trip, owner) -> None:  # noqa: F811
    session_id = _recording(client, api_prefix, trip, owner, end_after=timedelta(hours=2))
    walk = make_track([(1200, 5 * KMH)], seed=1)
    _upload_track(client, api_prefix, trip.id, owner, session_id, walk)
    items = _raw(client, api_prefix, trip.id, owner, session_id)
    assert {item['travel_mode_source'] for item in items} == {'AUTO'}
    modes = [item['travel_mode'] for item in items]
    assert modes[0] == 'UNKNOWN'
    assert modes[1:].count('WALK') >= 0.9 * (len(modes) - 1)

    other = _recording(client, api_prefix, trip, owner, start=START + timedelta(hours=3), end_after=timedelta(hours=1))
    _upload_track(client, api_prefix, trip.id, owner, other, walk, offset=3 * 3600, mode='TRAIN')
    picked = _raw(client, api_prefix, trip.id, owner, other)
    assert {(item['travel_mode'], item['travel_mode_source']) for item in picked} == {('TRAIN', 'USER')}


@pytest.mark.integration
def test_an_open_recording_leaves_its_live_tail_alone(client, api_prefix, trip, owner) -> None:  # noqa: F811
    session_id = _recording(client, api_prefix, trip, owner)
    walk = make_track([(1800, 5 * KMH)], seed=2)
    _upload_track(client, api_prefix, trip.id, owner, session_id, walk)
    items = _raw(client, api_prefix, trip.id, owner, session_id)
    tail = [item for item, t in zip(items, walk.times, strict=True) if walk.times[-1] - t <= 300]
    assert tail and {item['travel_mode'] for item in tail} == {'UNKNOWN'}
    _end_session(client, api_prefix, trip_id=trip.id, user=owner, session_id=session_id,
                 ended_at=START + timedelta(seconds=walk.times[-1] + 1))
    items = _raw(client, api_prefix, trip.id, owner, session_id)
    assert items[-1]['travel_mode'] == 'WALK'


@pytest.mark.integration
def test_back_to_automatic_rederives_and_reports_moved_neighbours(client, api_prefix, trip, owner) -> None:  # noqa: F811
    session_id = _recording(client, api_prefix, trip, owner, end_after=timedelta(hours=2))
    track = make_track([(900, 5 * KMH), (1500, 90 * KMH)], fix_every=15, doppler=0.5, seed=3)
    ids = _upload_track(client, api_prefix, trip.id, owner, session_id, track)
    middle = len(ids) // 2
    url = f'{api_prefix}/trips/{trip.id}/tracking/sessions/{session_id}/travel-mode'
    # Marking a few fixes in the middle of the walk as a short TRAIN ride
    # splits the walk; detection re-runs on the AUTO samples around it.
    walk_ids = ids[5 : middle // 2]
    set_train = client.patch(url, headers=_auth_headers(owner), json={
        'from_sample_id': walk_ids[0], 'to_sample_id': walk_ids[-1], 'travel_mode': 'TRAIN',
    })
    assert set_train.status_code == 200
    reset = client.patch(url, headers=_auth_headers(owner), json={
        'from_sample_id': walk_ids[0], 'to_sample_id': walk_ids[-1], 'travel_mode': None,
    })
    assert reset.status_code == 200, reset.text
    changed = {change['id']: change for change in reset.json()['changed']}
    # The range is back to AUTO and detected again as the walk it is.
    assert all(changed[sample_id]['travel_mode_source'] == 'AUTO' for sample_id in walk_ids)
    assert all(changed[sample_id]['travel_mode'] == 'WALK' for sample_id in walk_ids)
    items = {item['id']: item for item in _raw(client, api_prefix, trip.id, owner, session_id)}
    assert all(items[sample_id]['travel_mode'] == 'WALK' for sample_id in walk_ids)


@pytest.mark.integration
def test_range_changes_report_auto_neighbours_that_moved(client, api_prefix, trip, owner) -> None:  # noqa: F811
    session_id = _recording(client, api_prefix, trip, owner, end_after=timedelta(hours=2))
    # 10-minute fixes on a drive with one slow hop: alone it's a sparse BIKE
    # average (uncertain), filled as CAR from the drive on both sides.
    north, ids, samples = 0.0, [], []
    for k, speed in enumerate([0, 90, 20, 90, 90]):
        north += speed * KMH * 600
        sample_id = str(uuid.uuid4())
        ids.append(sample_id)
        samples.append({
            'id': sample_id, 'recorded_at': (START + timedelta(seconds=600 * k)).isoformat(),
            'latitude': 52.0 + north / 111_320, 'longitude': 5.0, 'accuracy_meters': 15, 'travel_mode': 'UNKNOWN',
        })
    response = client.post(
        f'{api_prefix}/trips/{trip.id}/tracking/sessions/{session_id}/samples/batch',
        headers=_auth_headers(owner), json={'samples': samples},
    )
    assert response.status_code == 200
    modes = [item['travel_mode'] for item in _raw(client, api_prefix, trip.id, owner, session_id)]
    assert modes == ['UNKNOWN', 'CAR', 'CAR', 'CAR', 'CAR']

    url = f'{api_prefix}/trips/{trip.id}/tracking/sessions/{session_id}/travel-mode'
    # The last two hops become a train: the slow hop now ends its stretch,
    # so it has no agreeing neighbour and loses its icon.
    train = client.patch(url, headers=_auth_headers(owner), json={
        'from_sample_id': ids[3], 'to_sample_id': ids[4], 'travel_mode': 'TRAIN',
    }).json()['changed']
    assert {change['id']: change['travel_mode'] for change in train} == {
        ids[2]: 'UNKNOWN', ids[3]: 'TRAIN', ids[4]: 'TRAIN',
    }
    automatic = client.patch(url, headers=_auth_headers(owner), json={
        'from_sample_id': ids[3], 'to_sample_id': ids[4], 'travel_mode': None,
    }).json()['changed']
    assert {change['id']: (change['travel_mode'], change['travel_mode_source']) for change in automatic} == {
        ids[2]: ('CAR', 'AUTO'), ids[3]: ('CAR', 'AUTO'), ids[4]: ('CAR', 'AUTO'),
    }


@pytest.mark.integration
def test_a_point_inserted_inside_an_auto_stretch_gets_its_mode(client, api_prefix, trip, owner) -> None:  # noqa: F811
    session_id = _recording(client, api_prefix, trip, owner, end_after=timedelta(hours=2))
    track = make_track([(1500, 90 * KMH)], fix_every=15, doppler=0.5, seed=5)
    _upload_track(client, api_prefix, trip.id, owner, session_id, track)
    items = _raw(client, api_prefix, trip.id, owner, session_id)
    points = [{'id': item['id'], 'latitude': item['latitude'], 'longitude': item['longitude']} for item in items]
    k = len(points) // 2
    inserted = {
        'latitude': (items[k]['latitude'] + items[k + 1]['latitude']) / 2,
        'longitude': (items[k]['longitude'] + items[k + 1]['longitude']) / 2,
    }
    response = client.put(
        f'{api_prefix}/trips/{trip.id}/tracking/sessions/{session_id}/points',
        headers=_auth_headers(owner),
        json={'points': [*points[: k + 1], inserted, *points[k + 1 :]]},
    )
    assert response.status_code == 204, response.text
    after = _raw(client, api_prefix, trip.id, owner, session_id)
    new = [item for item in after if item['id'] not in {point['id'] for point in points}]
    assert [(item['travel_mode'], item['travel_mode_source']) for item in new] == [('CAR', 'AUTO')]
    assert after[k + 1]['accuracy_meters'] is None  # a passenger, not evidence


# ---------------------------------------------------------------------------
# Timeline lines next to posts, gaps and recordings
# ---------------------------------------------------------------------------
def _route_segments(body) -> list[dict]:
    segments = list((body.get('opening_route') or {}).get('segments', []))
    for entry in body['entries']:
        segments += (entry['route_after'] or {}).get('segments', [])
    return segments


@pytest.fixture()
def flight_shaped(client, api_prefix, trip, owner):  # noqa: F811
    """Walking at an airport, a 2 h gap, a fix 900 km away, walking there."""
    session_id = _recording(client, api_prefix, trip, owner, end_after=timedelta(hours=4))
    before = make_track([(900, 4 * KMH)], seed=1)
    after = make_track([(900, 4 * KMH)], seed=2)
    _upload_track(client, api_prefix, trip.id, owner, session_id, before)
    gap_end = before.times[-1] + 7200
    _upload_track(client, api_prefix, trip.id, owner, session_id, after, offset=gap_end, shift=8.1)
    return session_id, before.times[-1], gap_end


@pytest.mark.integration
def test_the_line_across_a_flight_gap_has_no_mode(client, api_prefix, trip, owner, place, flight_shaped) -> None:  # noqa: F811
    _create_post(client, api_prefix, trip_id=trip.id, user=owner, place=place, title='Home', occurred_at=START - timedelta(hours=1))
    body = _timeline(client, api_prefix, trip.id, user=owner).json()
    segments = _route_segments(body)
    assert 'FLIGHT' not in _modes(segments) and 'CAR' not in _modes(segments)
    crossing = [s for s in segments if any(abs(a[1] - b[1]) > 4 for a, b in zip(s['geometry']['coordinates'], s['geometry']['coordinates'][1:]))]
    assert crossing and all(segment['travel_mode'] == 'UNKNOWN' for segment in crossing)
    assert 'WALK' in _modes(segments)


@pytest.mark.integration
def test_a_post_inside_the_gap_gives_the_flight_line_no_badge(client, api_prefix, trip, owner, place, flight_shaped) -> None:  # noqa: F811
    _, last_walk, gap_end = flight_shaped
    _create_post(client, api_prefix, trip_id=trip.id, user=owner, place=place, title='Home', occurred_at=START - timedelta(hours=1))
    _create_post(client, api_prefix, trip_id=trip.id, user=owner, place=place, title='Arrived',
                 occurred_at=START + timedelta(seconds=gap_end - 600))
    body = _timeline(client, api_prefix, trip.id, user=owner).json()
    into_post = body['entries'][0]['route_after']['segments'][-1]
    # Fix -> post: the next fix after the post ends an unresolved hop.
    assert into_post['travel_mode'] == 'UNKNOWN'
    assert 'WALK' in _modes(body['entries'][0]['route_after']['segments'])


@pytest.mark.integration
def test_a_post_in_a_long_straight_drive_keeps_car_on_both_sides(client, api_prefix, trip, owner, place) -> None:  # noqa: F811
    session_id = _recording(client, api_prefix, trip, owner, end_after=timedelta(hours=2))
    # Straight and steady, so simplification keeps few fixes far apart.
    track = make_track([(3600, 90 * KMH)], fix_every=15, accuracy=3, doppler=0.5, seed=6)
    _upload_track(client, api_prefix, trip.id, owner, session_id, track)
    _create_post(client, api_prefix, trip_id=trip.id, user=owner, place=place, title='Before', occurred_at=START - timedelta(minutes=5))
    _create_post(client, api_prefix, trip_id=trip.id, user=owner, place=place, title='Driving',
                 occurred_at=START + timedelta(seconds=1800))
    body = _timeline(client, api_prefix, trip.id, user=owner).json()
    before = body['entries'][0]['route_after']['segments']
    after = body['entries'][1]['route_after']['segments']
    assert before[-1]['travel_mode'] == 'CAR'
    assert after[0]['travel_mode'] == 'CAR'


@pytest.mark.integration
def test_a_last_post_after_the_final_walk_fix_keeps_walk(client, api_prefix, trip, owner, place) -> None:  # noqa: F811
    session_id = _recording(client, api_prefix, trip, owner, end_after=timedelta(hours=2))
    walk = make_track([(1200, 5 * KMH)], seed=7)
    _upload_track(client, api_prefix, trip.id, owner, session_id, walk)
    _create_post(client, api_prefix, trip_id=trip.id, user=owner, place=place, title='Start', occurred_at=START - timedelta(minutes=5))
    _create_post(client, api_prefix, trip_id=trip.id, user=owner, place=place, title='Coffee',
                 occurred_at=START + timedelta(seconds=walk.times[-1] + 240))
    body = _timeline(client, api_prefix, trip.id, user=owner).json()
    assert body['entries'][0]['route_after']['segments'][-1]['travel_mode'] == 'WALK'


@pytest.mark.integration
def test_two_recordings_are_not_joined_and_a_post_keeps_the_first_ones_walk(client, api_prefix, trip, owner, place) -> None:  # noqa: F811
    first = _recording(client, api_prefix, trip, owner, end_after=timedelta(minutes=30))
    walk = make_track([(1200, 5 * KMH)], seed=8)
    _upload_track(client, api_prefix, trip.id, owner, first, walk)
    second = _recording(client, api_prefix, trip, owner, start=START + timedelta(hours=1), end_after=timedelta(minutes=30))
    _upload_track(client, api_prefix, trip.id, owner, second, make_track([(1200, 5 * KMH)], seed=9), offset=3600, shift=0.05)
    _create_post(client, api_prefix, trip_id=trip.id, user=owner, place=place, title='Start', occurred_at=START - timedelta(minutes=5))
    body = _timeline(client, api_prefix, trip.id, user=owner).json()
    segments = body['entries'][0]['route_after']['segments']
    joins = [s for s in segments if s['edit'] is None and s['source'] == 'MOBILE_GPS']
    # The line from the first recording's last fix to the second's first fix.
    assert any(segment['travel_mode'] == 'UNKNOWN' for segment in joins)

    _create_post(client, api_prefix, trip_id=trip.id, user=owner, place=place, title='After the walk',
                 occurred_at=START + timedelta(seconds=walk.times[-1] + 180))
    body = _timeline(client, api_prefix, trip.id, user=owner).json()
    assert body['entries'][0]['route_after']['segments'][-1]['travel_mode'] == 'WALK'


@pytest.mark.integration
def test_a_post_before_a_flight_recording_keeps_the_walk_and_only_the_flight_is_a_plane(
    client, api_prefix, db_session, trip, owner, place  # noqa: F811
) -> None:
    session_id = _recording(client, api_prefix, trip, owner, end_after=timedelta(hours=1))
    walk = make_track([(1500, 4 * KMH)], seed=10)
    _upload_track(client, api_prefix, trip.id, owner, session_id, walk)
    flight = GpsTrackingSession(
        id=uuid.uuid4(), trip_id=trip.id, source='FLIGHT_TRACK',
        started_at=START + timedelta(hours=1, minutes=10), ended_at=START + timedelta(hours=3),
    )
    db_session.add(flight)
    db_session.flush()
    for index in range(4):
        db_session.add(GpsTrackSample(
            id=uuid.uuid4(), trip_id=trip.id, session_id=flight.id,
            recorded_at=START + timedelta(hours=1, minutes=10 + 30 * index),
            latitude=52.5 + index, longitude=5 + index, travel_mode='FLIGHT', is_display_retained=True,
        ))
    db_session.commit()
    _create_post(client, api_prefix, trip_id=trip.id, user=owner, place=place, title='Start', occurred_at=START - timedelta(minutes=5))
    _create_post(client, api_prefix, trip_id=trip.id, user=owner, place=place, title='Gate',
                 occurred_at=START + timedelta(seconds=walk.times[-1] + 120))
    body = _timeline(client, api_prefix, trip.id, user=owner).json()
    to_gate = body['entries'][0]['route_after']['segments']
    assert to_gate[-1]['travel_mode'] == 'WALK'
    segments = _route_segments(body)
    planes = [segment for segment in segments if segment['travel_mode'] == 'FLIGHT']
    assert planes and all(segment['source'] == 'FLIGHT_TRACK' for segment in planes)


@pytest.mark.integration
def test_members_only_tails_and_their_modes_stay_hidden_from_share_links(
    client, api_prefix, db_session, trip, owner, place  # noqa: F811
) -> None:
    trip.visibility = TripVisibility.PRIVATE
    trip.share_live_location = False
    db_session.add(TripShareLink(trip_id=trip.id, created_by=owner.id, token_hash=hash_share_token('detect-share')))
    db_session.commit()
    _create_post(client, api_prefix, trip_id=trip.id, user=owner, place=place, title='Start', occurred_at=START - timedelta(minutes=5))
    session_id = _recording(client, api_prefix, trip, owner)
    _upload_track(client, api_prefix, trip.id, owner, session_id, make_track([(1800, 5 * KMH)], seed=11))
    member_view = _timeline(client, api_prefix, trip.id, user=owner).json()
    tail = member_view['entries'][0]['route_after']['segments']
    assert 'WALK' in _modes(tail)
    assert all(segment['visible_to_members_only'] for segment in tail)
    shared = client.get(f'{api_prefix}/trips/{trip.id}/posts/timeline', headers={'X-Trip-Share-Token': 'detect-share'})
    assert shared.status_code == 200
    assert shared.json()['entries'][0]['route_after'] is None
    assert 'WALK' not in shared.text
