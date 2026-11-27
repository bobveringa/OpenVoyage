"""Setting transport modes over a range of one recording, and point edits."""

from __future__ import annotations

import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select

from factories.trips import add_trip_member, add_trip_viewer
from factories.users import create_user
from integration.api.test_tracking import (  # noqa: F401
    START,
    _auth_headers,
    _sample,
    trip,
    trip_owner,
    tracking,
)
from models.database.gps_tracking import GpsTrackingSession, GpsTrackSample
from models.database.trips import TripRole


def _walk(tracking, session_id, count=5, offset=0) -> list[str]:  # noqa: F811
    samples = [
        _sample(
            offset_seconds=offset + 60 * (index + 1),
            latitude=51.5 + index * 0.001,
        )
        for index in range(count)
    ]
    assert tracking.upload(session_id, samples).status_code == 200
    return [sample['id'] for sample in samples]


def _items(tracking, session_id) -> dict[str, tuple[str, str]]:  # noqa: F811
    return {
        item['id']: (item['travel_mode'], item['travel_mode_source'])
        for item in tracking.raw_samples(session_id).json()['items']
    }


def _all_auto(tracking, session_id) -> bool:  # noqa: F811
    return all(source == 'AUTO' for _, source in _items(tracking, session_id).values())


@pytest.mark.integration
def test_range_sets_user_modes_and_null_hands_them_back(tracking) -> None:  # noqa: F811
    session_id = uuid.uuid4()
    tracking.put_session(session_id, started_at=START)
    ids = _walk(tracking, session_id)

    response = tracking.set_mode(
        session_id, from_sample_id=ids[1], to_sample_id=ids[3], travel_mode='TRAIN'
    )
    assert response.status_code == 200, response.text
    assert {change['id'] for change in response.json()['changed']} == set(ids[1:4])
    items = _items(tracking, session_id)
    assert [items[sample_id] for sample_id in ids] == [
        ('UNKNOWN', 'AUTO'),
        ('TRAIN', 'USER'),
        ('TRAIN', 'USER'),
        ('TRAIN', 'USER'),
        ('UNKNOWN', 'AUTO'),
    ]

    # Explicit UNKNOWN is a person saying "no icon here".
    tracking.set_mode(
        session_id, from_sample_id=ids[1], to_sample_id=ids[1], travel_mode='UNKNOWN'
    )
    assert _items(tracking, session_id)[ids[1]] == ('UNKNOWN', 'USER')

    reset = tracking.set_mode(
        session_id, from_sample_id=ids[1], to_sample_id=ids[3], travel_mode=None
    )
    assert reset.status_code == 200
    assert _all_auto(tracking, session_id)


@pytest.mark.integration
def test_range_after_a_sample_leaves_that_sample_alone(tracking) -> None:  # noqa: F811
    session_id = uuid.uuid4()
    tracking.put_session(session_id, started_at=START)
    ids = _walk(tracking, session_id)
    response = tracking.set_mode(
        session_id, after_sample_id=ids[1], to_sample_id=ids[3], travel_mode='BUS'
    )
    assert response.status_code == 200
    items = _items(tracking, session_id)
    assert items[ids[1]] == ('UNKNOWN', 'AUTO')
    assert [items[sample_id][0] for sample_id in ids[2:4]] == ['BUS', 'BUS']


@pytest.mark.integration
def test_range_requires_exactly_one_start_and_a_non_empty_range(tracking) -> None:  # noqa: F811
    session_id = uuid.uuid4()
    tracking.put_session(session_id, started_at=START)
    ids = _walk(tracking, session_id)
    url = f'{tracking.base}/sessions/{session_id}/travel-mode'
    both = {
        'from_sample_id': ids[0],
        'after_sample_id': ids[0],
        'to_sample_id': ids[2],
        'travel_mode': 'CAR',
    }
    neither = {'to_sample_id': ids[2], 'travel_mode': 'CAR'}
    for body in (both, neither):
        response = tracking.client.patch(url, headers=tracking.headers, json=body)
        assert response.status_code == 422
    reversed_range = tracking.set_mode(
        session_id, from_sample_id=ids[3], to_sample_id=ids[1], travel_mode='CAR'
    )
    assert reversed_range.status_code == 422
    after_the_end = tracking.set_mode(
        session_id, after_sample_id=ids[2], to_sample_id=ids[2], travel_mode='CAR'
    )
    assert after_the_end.status_code == 422
    assert _all_auto(tracking, session_id)


@pytest.mark.integration
def test_range_rejects_a_sample_of_another_session(tracking) -> None:  # noqa: F811
    first, second = uuid.uuid4(), uuid.uuid4()
    tracking.put_session(first, started_at=START, ended_at=START + timedelta(hours=1))
    tracking.put_session(second, started_at=START + timedelta(hours=2))
    mine = _walk(tracking, first, count=2)
    theirs = _walk(tracking, second, count=2, offset=7200)
    response = tracking.set_mode(
        first, from_sample_id=mine[0], to_sample_id=theirs[1], travel_mode='CAR'
    )
    assert response.status_code == 404
    assert _all_auto(tracking, first)


@pytest.mark.integration
def test_range_is_forbidden_without_manage_tracking(
    tracking,  # noqa: F811
    client,
    db_session,
    trip,  # noqa: F811
    trip_owner,  # noqa: F811
) -> None:
    session_id = uuid.uuid4()
    tracking.put_session(session_id, started_at=START)
    ids = _walk(tracking, session_id, count=2)
    viewer = create_user(db_session, password='TrackPass123!')
    add_trip_viewer(
        db_session, trip_id=trip.id, user_id=viewer.id, created_by=trip_owner.id
    )
    response = client.patch(
        f'{tracking.base}/sessions/{session_id}/travel-mode',
        headers=_auth_headers(viewer),
        json={'from_sample_id': ids[0], 'to_sample_id': ids[1], 'travel_mode': 'CAR'},
    )
    assert response.status_code == 403
    assert _all_auto(tracking, session_id)

    # Members manage tracking, so they may correct modes.
    member = create_user(db_session, password='TrackPass123!')
    add_trip_member(db_session, trip_id=trip.id, user_id=member.id, role=TripRole.MEMBER)
    response = client.patch(
        f'{tracking.base}/sessions/{session_id}/travel-mode',
        headers=_auth_headers(member),
        json={'from_sample_id': ids[0], 'to_sample_id': ids[1], 'travel_mode': 'CAR'},
    )
    assert response.status_code == 200


@pytest.mark.integration
def test_range_conflicts_on_flight_and_deleted_sessions(
    tracking,  # noqa: F811
    db_session,
    trip,  # noqa: F811
) -> None:
    flight = GpsTrackingSession(
        id=uuid.uuid4(),
        trip_id=trip.id,
        source='FLIGHT_TRACK',
        started_at=START,
        ended_at=START + timedelta(hours=2),
    )
    db_session.add(flight)
    db_session.flush()
    sample_id = uuid.uuid4()
    db_session.add(
        GpsTrackSample(
            id=sample_id,
            trip_id=trip.id,
            session_id=flight.id,
            recorded_at=START + timedelta(minutes=5),
            latitude=51.5,
            longitude=5.5,
            travel_mode='FLIGHT',
        )
    )
    db_session.commit()
    response = tracking.set_mode(
        flight.id,
        from_sample_id=str(sample_id),
        to_sample_id=str(sample_id),
        travel_mode='WALK',
    )
    assert response.status_code == 409
    assert response.json()['detail']['code'] == 'flight_session'
    db_session.expire_all()
    stored = db_session.scalar(select(GpsTrackSample).where(GpsTrackSample.id == sample_id))
    assert stored.travel_mode == 'FLIGHT'

    session_id = uuid.uuid4()
    tracking.put_session(session_id, started_at=START + timedelta(hours=3))
    ids = _walk(tracking, session_id, count=1, offset=3 * 3600)
    tracking.delete_session(session_id)
    deleted = tracking.set_mode(
        session_id, from_sample_id=ids[0], to_sample_id=ids[0], travel_mode='WALK'
    )
    assert deleted.status_code == 409
    assert deleted.json()['detail']['code'] == 'session_deleted'


@pytest.mark.integration
def test_a_user_edit_survives_later_uploads(tracking) -> None:  # noqa: F811
    session_id = uuid.uuid4()
    tracking.put_session(session_id, started_at=START)
    ids = _walk(tracking, session_id, count=3)
    tracking.set_mode(
        session_id, from_sample_id=ids[0], to_sample_id=ids[2], travel_mode='FERRY'
    )
    _walk(tracking, session_id, count=3, offset=600)
    items = _items(tracking, session_id)
    assert [items[sample_id] for sample_id in ids] == [('FERRY', 'USER')] * 3


@pytest.mark.integration
def test_points_keep_modes_and_inserted_points_join_their_stretch(tracking) -> None:  # noqa: F811
    session_id = uuid.uuid4()
    tracking.put_session(session_id, started_at=START, ended_at=START + timedelta(hours=1))
    ids = _walk(tracking, session_id, count=4)
    tracking.set_mode(
        session_id, from_sample_id=ids[0], to_sample_id=ids[1], travel_mode='TRAIN'
    )
    items = tracking.raw_samples(session_id).json()['items']
    before = _items(tracking, session_id)

    points = [
        {'id': item['id'], 'latitude': item['latitude'], 'longitude': item['longitude']}
        for item in items
    ]
    # One point inside the USER train stretch and one inside the AUTO rest. An
    # old app still sending travel_mode is ignored.
    train_insert = {'latitude': 51.5005, 'longitude': 5.5, 'travel_mode': 'WALK'}
    auto_insert = {'latitude': 51.5025, 'longitude': 5.5}
    response = tracking.client.put(
        f'{tracking.base}/sessions/{session_id}/points',
        headers=tracking.headers,
        json={
            'points': [
                points[0],
                train_insert,
                points[1],
                points[2],
                auto_insert,
                points[3],
            ]
        },
    )
    assert response.status_code == 204, response.text

    after = tracking.raw_samples(session_id).json()['items']
    kept = {
        item['id']: (item['travel_mode'], item['travel_mode_source'])
        for item in after
        if item['id'] in before
    }
    assert kept == before
    inserted = [
        (item['travel_mode'], item['travel_mode_source'])
        for item in after
        if item['id'] not in before
    ]
    assert inserted[0] == ('TRAIN', 'USER')
    assert inserted[1][1] == 'AUTO'
    # The train stretch is still one run.
    assert [item['travel_mode'] for item in after][:3] == ['TRAIN'] * 3
