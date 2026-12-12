
from planning_helpers import planning_body
from datetime import date, timedelta

import pytest

from core import security
from factories.places import create_place
from factories.trips import add_trip_member, add_trip_viewer, create_trip
from factories.users import create_user
from models.database.base import utcnow
from models.database.gps_privacy_zones import GpsPrivacyZone
from models.database.trips import TripVisibility


def auth(user):
    tokens = security.create_auth_tokens(subject=user.id, email=user.email)
    return {'Authorization': f'Bearer {tokens["access_token"]}'}


@pytest.mark.integration
def test_route_overview_keeps_planned_route_inside_gps_privacy_zone(
    client, db_session, api_prefix
):
    owner = create_user(db_session)
    trip = create_trip(db_session, owner_id=owner.id, visibility=TripVisibility.PUBLIC)
    root = f'{api_prefix}/trips/{trip.id}/itinerary'
    headers = auth(owner)
    departure = {'latitude': 52.0, 'longitude': 5.0}
    destination = {'latitude': 52.001, 'longitude': 5.001}
    stop = client.post(
        f'{root}/stops',
        headers={**headers, 'If-Match': '"0"'},
        json={
            'location': destination,
            'title': 'Destination',
            'planned_nights': 1,
            'planned_start_date': '2099-05-10',
            'placement': {'after_stop_id': None},
        },
    )
    assert stop.status_code == 201, stop.text
    connection = client.post(
        f'{root}/connections',
        headers={**headers, 'If-Match': stop.headers['etag']},
        json={
            'from': {'type': 'LOCATION', 'location': departure},
            'to': {'type': 'STOP', 'stop_id': planning_body(stop)['stops'][0]['id']},
            'segments': [{'travel_mode': 'CAR'}],
        },
    )
    assert connection.status_code == 201, connection.text
    before = client.get(f'{root}/overview')
    assert before.status_code == 200, before.text
    assert planning_body(before)['connections'][0]['route']['geometry']['coordinates'] == [
        [5.0, 52.0], [5.001, 52.001],
    ]

    db_session.add(
        GpsPrivacyZone(user_id=owner.id, name='Home', radius_meters=1000, **departure)
    )
    db_session.commit()

    after = client.get(f'{root}/overview')
    assert after.status_code == 200, after.text
    assert planning_body(after) == planning_body(before)


@pytest.mark.integration
@pytest.mark.parametrize(
    'arrived_days_ago,shows_outbound,shows_return',
    [(-1, True, True), (0, True, True), (1, False, True), (3, False, True), (4, False, False)],
)
def test_route_overview_drops_connections_after_their_travel_day(
    client, db_session, api_prefix, arrived_days_ago, shows_outbound, shows_return
):
    # Home -> Hotel (3 nights) -> Home. The travel day stays for live guidance;
    # afterwards the leg is history and must not be drawn as the way ahead.
    owner = create_user(db_session)
    arrival = date.today() - timedelta(days=arrived_days_ago)
    trip = create_trip(db_session, owner_id=owner.id, start_date=arrival)
    root = f'{api_prefix}/trips/{trip.id}/itinerary'
    headers = auth(owner)
    home = {'type': 'LOCATION', 'location': {'latitude': 52.0, 'longitude': 5.0}}
    stop = client.post(
        f'{root}/stops',
        headers={**headers, 'If-Match': '"0"'},
        json={
            'location': {'latitude': 41.4, 'longitude': 2.2},
            'title': 'Hotel',
            'planned_nights': 3,
            'planned_start_date': arrival.isoformat(),
            'placement': {'after_stop_id': None},
        },
    )
    assert stop.status_code == 201, stop.text
    hotel = {'type': 'STOP', 'stop_id': planning_body(stop)['stops'][0]['id']}
    etag = stop.headers['etag']
    ids = {}
    for name, ends in [('outbound', (home, hotel)), ('return', (hotel, home))]:
        created = client.post(
            f'{root}/connections',
            headers={**headers, 'If-Match': etag},
            json={'from': ends[0], 'to': ends[1], 'segments': [{'travel_mode': 'CAR'}]},
        )
        assert created.status_code == 201, created.text
        ids[name], etag = planning_body(created)['id'], created.headers['etag']

    overview = client.get(f'{root}/overview', headers=headers)
    assert overview.status_code == 200, overview.text
    shown = {connection['id'] for connection in planning_body(overview)['connections']}
    assert (ids['outbound'] in shown) is shows_outbound
    assert (ids['return'] in shown) is shows_return
    # Planning still sees the whole itinerary.
    itinerary = client.get(root, headers=headers)
    assert len(planning_body(itinerary)['connections']) == 2


@pytest.mark.integration
@pytest.mark.parametrize(
    'audience,can_view,can_plan',
    [
        ('owner', True, True),
        ('member', True, True),
        ('viewer', True, False),
        ('share', True, False),
        ('signed_in_share', True, False),
        ('public', True, False),
        ('signed_in_public', True, False),
        ('platform', True, False),
        ('anonymous_platform', False, False),
        ('outsider', False, False),
        ('anonymous', False, False),
        ('revoked_share', False, False),
        ('expired_share', False, False),
        ('invalid_share', False, False),
    ],
)
def test_route_overview_access_and_private_planning_boundaries(
    client,
    db_session,
    api_prefix,
    audience,
    can_view,
    can_plan,
):
    owner = create_user(db_session, password='ItineraryPass123!')
    reader = create_user(db_session, password='ItineraryPass123!')
    visibility = (
        TripVisibility.PUBLIC
        if audience in {'public', 'signed_in_public'}
        else TripVisibility.PLATFORM_PUBLIC
        if 'platform' in audience
        else TripVisibility.PRIVATE
    )
    trip = create_trip(db_session, owner_id=owner.id, visibility=visibility)
    root = f'{api_prefix}/trips/{trip.id}/itinerary'
    headers = auth(owner)
    place = create_place(db_session, name='Amsterdam')
    stop_response = client.post(
        f'{root}/stops',
        headers={**headers, 'If-Match': '"0"'},
        json={
            'location': {'place_id': str(place.id)},
            'title': 'Private title QF6842',
            'planned_nights': 3,
            'planned_start_date': '2099-05-10', 'placement': {'after_stop_id': None},
        },
    )
    assert stop_response.status_code == 201
    stop_id = planning_body(stop_response)['stops'][0]['id']
    notes_response = client.put(
        f'{root}/stops/{stop_id}/notes',
        headers=headers,
        json={'notes': 'Private stop note', 'based_on': None},
    )
    assert notes_response.status_code == 200
    connection_response = client.post(
        f'{root}/connections',
        headers={**headers, 'If-Match': '"1"'},
        json={
            'from': {
                'type': 'LOCATION',
                'location': {'latitude': 51.5, 'longitude': -0.1},
            },
            'to': {'type': 'STOP', 'stop_id': stop_id},
            'notes': 'Private connection note',
            'segments': [
                {
                    'travel_mode': 'FLIGHT',
                    'notes': 'Private segment note',
                    'flight': {
                        'flight_number': 'QF6842',
                        'departure_date': '2099-05-09',
                    },
                }
            ],
        },
    )
    assert connection_response.status_code == 201
    connection_id = planning_body(connection_response)['id']

    reader_headers = {}
    if audience == 'owner':
        reader_headers = headers
    elif audience == 'member':
        add_trip_member(db_session, trip_id=trip.id, user_id=reader.id)
        reader_headers = auth(reader)
    elif audience == 'viewer':
        add_trip_viewer(
            db_session, trip_id=trip.id, user_id=reader.id, created_by=owner.id
        )
        reader_headers = auth(reader)
    elif audience in {'outsider', 'platform', 'signed_in_public', 'signed_in_share'}:
        reader_headers = auth(reader)

    if 'share' in audience:
        link = client.post(
            f'{api_prefix}/trips/{trip.id}/share-links', headers=headers, json={}
        )
        assert link.status_code == 201
        reader_headers['X-Trip-Share-Token'] = planning_body(link)['token']
        if audience in {'revoked_share', 'expired_share'}:
            update = (
                {'revoked': True}
                if audience == 'revoked_share'
                else {
                    'expires_at': (utcnow() - timedelta(days=1)).isoformat(),
                }
            )
            result = client.patch(
                f'{api_prefix}/trips/{trip.id}/share-links/{planning_body(link)["id"]}',
                headers=headers,
                json=update,
            )
            assert result.status_code == 200
        elif audience == 'invalid_share':
            reader_headers['X-Trip-Share-Token'] = 'invalid'

    overview = client.get(f'{root}/overview', headers=reader_headers)
    assert overview.status_code == (200 if can_view else 404)
    for path in ['', f'/stops/{stop_id}', f'/connections/{connection_id}']:
        result = client.get(f'{root}{path}', headers=reader_headers)
        assert result.status_code == (200 if can_plan else 403 if can_view else 404)

    if not can_view:
        return
    data = planning_body(overview)
    assert overview.headers['cache-control'] == 'private, no-store'
    assert data['stops'][0]['title'] == 'Amsterdam'
    assert data['stops'][0]['visited'] is False
    assert data['connections'][0]['from']['type'] == 'LOCATION'
    assert data['connections'][0]['to']['stop_id'] == stop_id
    assert (
        data['connections'][0]['route']['geometry'] == planning_body(connection_response)['route']['geometry']
    )
    assert data['connections'][0]['segments'][0]['intent'] == {'travel_mode': 'FLIGHT'}

    forbidden = {
        'notes',
        'planned_start_date',
        'planned_nights',
        'same_day_position',
        'flight',
        'flight_number',
        'departure_date',
        'lookup',
        'candidate_id',
        'scheduled_departure',
        'scheduled_arrival',
        'service_company',
        'service_number',
        'duration_seconds',
        'route_options',
        'warnings',
        'created_by',
        'created_at',
        'updated_at',
        'notes_updated_at',
        'notes_updated_by',
        'replaced_change_by',
        'stays',
        'stay_type',
        'booking_reference',
        'check_in_date',
        'itinerary_revision',
    }

    def check(value):
        if isinstance(value, dict):
            assert not forbidden.intersection(value)
            for child in value.values():
                check(child)
        elif isinstance(value, list):
            for child in value:
                check(child)

    check(data)
    assert 'QF6842' not in overview.text
    assert 'Private' not in overview.text
    assert '2099-05' not in overview.text

    if can_plan:
        assert (
            planning_body(client.get(f'{root}/connections/{connection_id}', headers=reader_headers))['notes']
            == 'Private connection note'
        )
