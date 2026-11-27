"""Transport mode source and the write-only activity hint."""

from __future__ import annotations

import json
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select

from integration.api.test_tracking import (  # noqa: F401
    START,
    TrackingClient,
    _create_zone,
    _sample,
    trip,
    trip_owner,
    tracking,
)
from models.database.gps_tracking import GpsTrackSample
from models.database.trips import TripShareLink, TripVisibility
from services.trip_access import hash_share_token


def _stored(db_session, sample_id: str) -> GpsTrackSample | None:
    db_session.expire_all()
    return db_session.scalar(
        select(GpsTrackSample).where(GpsTrackSample.id == uuid.UUID(sample_id))
    )


@pytest.mark.integration
def test_upload_marks_unknown_as_auto_and_a_picked_mode_as_user(tracking) -> None:  # noqa: F811
    session_id = uuid.uuid4()
    tracking.put_session(session_id, started_at=START)
    automatic = _sample(offset_seconds=60)
    picked = _sample(offset_seconds=120, travel_mode='WALK', latitude=51.501)
    assert tracking.upload(session_id, [automatic, picked]).status_code == 200

    items = {item['id']: item for item in tracking.raw_samples(session_id).json()['items']}
    assert items[automatic['id']]['travel_mode_source'] == 'AUTO'
    assert items[picked['id']]['travel_mode'] == 'WALK'
    assert items[picked['id']]['travel_mode_source'] == 'USER'


@pytest.mark.integration
def test_activity_is_stored_but_never_returned(
    tracking, client, api_prefix, db_session, trip  # noqa: F811
) -> None:
    session_id = uuid.uuid4()
    tracking.put_session(session_id, started_at=START)
    samples = [
        {**_sample(offset_seconds=60 * index, latitude=51.5 + index * 0.01), 'activity': 'VEHICLE'}
        for index in range(1, 4)
    ]
    assert tracking.upload(session_id, samples).status_code == 200
    assert _stored(db_session, samples[0]['id']).activity == 'VEHICLE'

    # A duplicate re-upload changes neither the source nor the activity.
    replay = {**samples[0], 'activity': 'FOOT', 'travel_mode': 'TRAIN'}
    assert tracking.upload(session_id, [replay]).json()['duplicate_samples'] == 1
    stored = _stored(db_session, samples[0]['id'])
    assert (stored.activity, stored.travel_mode, stored.travel_mode_source) == (
        'VEHICLE',
        'UNKNOWN',
        'AUTO',
    )

    raw = tracking.raw_samples(session_id)
    assert 'activity' not in raw.json()['items'][0]
    assert 'VEHICLE' not in raw.text

    tracking.end_session(session_id, ended_at=START + timedelta(minutes=10))
    timeline = client.get(
        f'{api_prefix}/trips/{trip.id}/posts/timeline', headers=tracking.headers
    )
    assert timeline.status_code == 200
    assert timeline.json()['opening_route'] is not None
    assert 'activity' not in json.dumps(timeline.json())
    assert 'VEHICLE' not in timeline.text


@pytest.mark.integration
def test_activity_is_absent_for_share_link_readers(
    tracking, client, api_prefix, db_session, trip, trip_owner  # noqa: F811
) -> None:
    trip.visibility = TripVisibility.PRIVATE
    trip.share_live_location = True
    db_session.add(
        TripShareLink(
            trip_id=trip.id,
            created_by=trip_owner.id,
            token_hash=hash_share_token('mode-share-test'),
        )
    )
    db_session.commit()
    session_id = uuid.uuid4()
    tracking.put_session(session_id, started_at=START)
    tracking.upload(
        session_id,
        [
            {**_sample(offset_seconds=60 * index, latitude=51.5 + index * 0.01), 'activity': 'BIKE'}
            for index in range(1, 4)
        ],
    )
    shared = client.get(
        f'{api_prefix}/trips/{trip.id}/posts/timeline',
        headers={'X-Trip-Share-Token': 'mode-share-test'},
    )
    assert shared.status_code == 200
    assert shared.json()['opening_route'] is not None
    assert 'activity' not in shared.text
    assert 'BIKE' not in shared.text
    assert 'travel_mode_source' not in shared.text


@pytest.mark.integration
def test_a_sample_inside_a_privacy_zone_stores_no_activity(
    tracking, client, api_prefix, db_session, trip_owner  # noqa: F811
) -> None:
    _create_zone(client, api_prefix, trip_owner, latitude=51.4416, longitude=5.4697)
    session_id = uuid.uuid4()
    tracking.put_session(session_id, started_at=START)
    sample = {**_sample(offset_seconds=60, latitude=51.4416, longitude=5.4697), 'activity': 'FOOT'}
    assert tracking.upload(session_id, [sample]).json()['filtered_samples'] == 1
    assert _stored(db_session, sample['id']) is None
    assert db_session.scalar(select(GpsTrackSample.id).where(GpsTrackSample.activity.is_not(None))) is None


@pytest.mark.integration
def test_unknown_activity_values_are_rejected(tracking) -> None:  # noqa: F811
    session_id = uuid.uuid4()
    tracking.put_session(session_id, started_at=START)
    response = tracking.upload(session_id, [{**_sample(offset_seconds=60), 'activity': 'RUNNING'}])
    assert response.status_code == 422
