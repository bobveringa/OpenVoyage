"""The timeline's segment edit ranges, and who may see them."""

from __future__ import annotations

import uuid
from datetime import timedelta

import pytest

from factories.trips import add_trip_member, add_trip_viewer
from factories.users import create_user
from integration.api.test_tracking_timeline import (  # noqa: F401
    START,
    _auth_headers,
    _create_post,
    _end_session,
    _open_session,
    _timeline,
    owner,
    place,
    trip,
)
from models.database.gps_tracking import GpsTrackingSession, GpsTrackSample
from models.database.trips import TripRole, TripShareLink
from services.trip_access import hash_share_token

# A zigzag, so display simplification keeps every fix.
FIXES = [
    (600, 52.000, 5.000),
    (1200, 52.010, 5.020),
    (1800, 52.000, 5.040),
    (2400, 52.010, 5.060),
    (3000, 52.000, 5.080),
]


def _upload_ids(client, api_prefix, *, trip_id, user, session_id) -> list[str]:
    ids = [str(uuid.uuid4()) for _ in FIXES]
    response = client.post(
        f'{api_prefix}/trips/{trip_id}/tracking/sessions/{session_id}/samples/batch',
        headers=_auth_headers(user),
        json={
            'samples': [
                {
                    'id': sample_id,
                    'recorded_at': (START + timedelta(seconds=offset)).isoformat(),
                    'latitude': latitude,
                    'longitude': longitude,
                    'accuracy_meters': 10,
                }
                for sample_id, (offset, latitude, longitude) in zip(ids, FIXES, strict=True)
            ]
        },
    )
    assert response.status_code == 200, response.text
    # Set by a person, so detection never changes them.
    response = client.patch(
        f'{api_prefix}/trips/{trip_id}/tracking/sessions/{session_id}/travel-mode',
        headers=_auth_headers(user),
        json={'from_sample_id': ids[0], 'to_sample_id': ids[-1], 'travel_mode': 'WALK'},
    )
    assert response.status_code == 200, response.text
    return ids


def _segments(body) -> list[dict]:
    segments = list((body.get('opening_route') or {}).get('segments', []))
    for entry in body['entries']:
        segments += (entry['route_after'] or {}).get('segments', [])
    return segments


@pytest.fixture()
def recorded(client, api_prefix, db_session, trip, owner, place):  # noqa: F811
    """One recording with a post in the middle and a post after it ended."""
    session_id = _open_session(client, api_prefix, trip_id=trip.id, user=owner)
    ids = _upload_ids(client, api_prefix, trip_id=trip.id, user=owner, session_id=session_id)
    _end_session(
        client, api_prefix, trip_id=trip.id, user=owner,
        session_id=session_id, ended_at=START + timedelta(seconds=3300),
    )
    _create_post(client, api_prefix, trip_id=trip.id, user=owner, place=place,
                 title='Middle', occurred_at=START + timedelta(seconds=2100))
    _create_post(client, api_prefix, trip_id=trip.id, user=owner, place=place,
                 title='After', occurred_at=START + timedelta(seconds=3100))
    _create_post(client, api_prefix, trip_id=trip.id, user=owner, place=place,
                 title='Later', occurred_at=START + timedelta(seconds=5000))
    return session_id, ids


@pytest.mark.integration
def test_owner_gets_fix_ranges_on_phone_segments(
    client, api_prefix, trip, owner, recorded  # noqa: F811
) -> None:
    session_id, ids = recorded
    body = _timeline(client, api_prefix, trip.id, user=owner).json()

    opening = body['opening_route']['segments']
    # Fix -> post: the line into the post takes the next fix after it.
    assert opening[-1]['edit'] == {
        'session_id': str(session_id),
        'after_sample_id': ids[0],
        'to_sample_id': ids[3],
    }
    middle, after = (entry['route_after']['segments'] for entry in body['entries'][:2])
    assert body['entries'][2]['route_after'] is None
    # Post -> fix: the line out of the post starts at the last fix before it.
    assert middle[0]['edit']['after_sample_id'] == ids[2]
    assert middle[0]['edit']['session_id'] == str(session_id)
    # The recording has no fix after the post 'After', so the range ends at
    # the segment's last fix and the line into the post is not editable.
    assert middle[-1]['edit']['to_sample_id'] == ids[4]
    # Post -> post with no GPS between is a connector, never editable.
    assert [segment['source'] for segment in after] == ['POST_CONNECTOR']
    assert after[0]['edit'] is None


@pytest.mark.integration
def test_viewers_and_share_links_never_see_fix_ranges(
    client, api_prefix, db_session, trip, owner, recorded  # noqa: F811
) -> None:
    viewer = create_user(db_session, password='TrackPass123!')
    add_trip_viewer(db_session, trip_id=trip.id, user_id=viewer.id, created_by=owner.id)
    db_session.add(
        TripShareLink(
            trip_id=trip.id,
            created_by=owner.id,
            token_hash=hash_share_token('edit-share-test'),
        )
    )
    trip.share_live_location = True
    db_session.commit()

    readers = {
        'viewer': _timeline(client, api_prefix, trip.id, user=viewer),
        'share link': client.get(
            f'{api_prefix}/trips/{trip.id}/posts/timeline',
            headers={'X-Trip-Share-Token': 'edit-share-test'},
        ),
        'public': _timeline(client, api_prefix, trip.id),
    }
    session_id, ids = recorded
    for name, response in readers.items():
        assert response.status_code == 200, name
        segments = _segments(response.json())
        assert segments, name
        assert all(segment['edit'] is None for segment in segments), name
        assert str(session_id) not in response.text, name
        assert not any(sample_id in response.text for sample_id in ids), name


@pytest.mark.integration
def test_members_without_manage_tracking_get_no_ranges(
    client, api_prefix, db_session, trip, owner, recorded, monkeypatch  # noqa: F811
) -> None:
    member = create_user(db_session, password='TrackPass123!')
    add_trip_member(db_session, trip_id=trip.id, user_id=member.id, role=TripRole.MEMBER)
    with_permission = _segments(_timeline(client, api_prefix, trip.id, user=member).json())
    assert any(segment['edit'] for segment in with_permission)

    # Every role manages tracking today; the gate must still hold for one that doesn't.
    monkeypatch.setattr(
        'services.post_timeline_service.role_has_permission',
        lambda role, permission: False,
    )
    without = _segments(_timeline(client, api_prefix, trip.id, user=member).json())
    assert without and all(segment['edit'] is None for segment in without)


@pytest.mark.integration
def test_flight_segments_have_no_range(
    client, api_prefix, db_session, trip, owner  # noqa: F811
) -> None:
    flight = GpsTrackingSession(
        id=uuid.uuid4(), trip_id=trip.id, source='FLIGHT_TRACK',
        started_at=START, ended_at=START + timedelta(hours=2),
    )
    db_session.add(flight)
    db_session.flush()
    for index in range(3):
        db_session.add(GpsTrackSample(
            id=uuid.uuid4(), trip_id=trip.id, session_id=flight.id,
            recorded_at=START + timedelta(minutes=10 * (index + 1)),
            latitude=50 + index, longitude=5 + index, travel_mode='FLIGHT',
            is_display_retained=True,
        ))
    db_session.commit()
    segments = _segments(_timeline(client, api_prefix, trip.id, user=owner).json())
    assert [segment['source'] for segment in segments] == ['FLIGHT_TRACK']
    assert segments[0]['edit'] is None
