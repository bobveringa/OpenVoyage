from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from core import security
from factories.media import create_media
from factories.places import create_place
from factories.trips import add_trip_member, create_trip
from factories.users import create_user
from models.database.posts import Post, PostMedia
from models.database.trips import TripRole, TripVisibility

OCCURRED_AT = '2026-06-29T10:30:00+00:00'
OCCURRED_AT_RESPONSE = '2026-06-29T10:30:00Z'


@pytest.mark.integration
@pytest.mark.parametrize('publish', [False, True])
@pytest.mark.parametrize('offset', [0, -7, 9])
def test_future_post_dates_are_rejected(client, db_session, api_prefix, publish, offset):
    owner = create_user(db_session, password='PostsPass123!')
    trip = create_trip(db_session, owner_id=owner.id, visibility=TripVisibility.PUBLIC)
    place = create_place(db_session)
    future = (datetime.now(timezone.utc) + timedelta(days=1)).astimezone(
        timezone(timedelta(hours=offset))
    ).isoformat()
    base = f'{api_prefix}/trips/{trip.id}/posts'
    headers = _auth_headers(owner)
    response = client.post(base, headers=headers, json={
        'title': 'Future', 'body': 'Future', 'location': _place_location(place),
        'occurred_at': future, 'publish': publish,
    })
    assert response.status_code == 422
    assert response.json()['detail'] == 'Post date and time cannot be in the future.'
    assert db_session.scalars(select(Post).where(Post.trip_id == trip.id)).all() == []

    created = _create_post(client, db_session, api_prefix, trip_id=trip.id,
        user=owner, place=place, title='Past', occurred_at=OCCURRED_AT, publish=False)
    post_url = f'{base}/{created["id"]}'
    mutation_headers = {**headers, 'If-Match': f'"{created["revision"]}"'}
    response = client.patch(post_url, headers=mutation_headers, json={'occurred_at': future})
    assert response.status_code == 422
    stored = db_session.get(Post, uuid.UUID(created['id']))
    db_session.refresh(stored)
    assert stored.occurred_at.isoformat() == OCCURRED_AT
    assert stored.revision == created['revision']

    # Legacy rows must be corrected before editing or publishing them.
    stored.occurred_at = datetime.fromisoformat(future)
    db_session.commit()
    assert client.patch(post_url, headers=mutation_headers, json={'title': 'Edit'}).status_code == 422
    assert client.post(f'{post_url}/publish', headers=mutation_headers).status_code == 422
    corrected = client.patch(post_url, headers=mutation_headers, json={'occurred_at': OCCURRED_AT})
    assert corrected.status_code == 200
    response = client.post(f'{post_url}/publish', headers={
        **headers, 'If-Match': f'"{corrected.json()["revision"]}"',
    })
    assert response.status_code == 200


def _auth_headers(user) -> dict[str, str]:
    tokens = security.create_auth_tokens(subject=user.id, email=user.email)
    return {'Authorization': f'Bearer {tokens["access_token"]}'}


def _place_location(place) -> dict[str, str]:
    return {'place_id': str(place.id)}


def _create_post(
    client,
    db_session,
    api_prefix: str,
    *,
    trip_id: uuid.UUID,
    user,
    place,
    title: str,
    occurred_at: str,
    publish: bool,
) -> dict:
    media = create_media(
        db_session,
        storage_path=f'media/post-{uuid.uuid4()}.jpg',
        created_by=user.id,
    )
    response = client.post(
        f'{api_prefix}/trips/{trip_id}/posts',
        headers=_auth_headers(user),
        json={
            'title': title,
            'body': title,
            'location': _place_location(place),
            'occurred_at': occurred_at,
            'media_ids': [str(media.id)],
            'publish': publish,
        },
    )
    assert response.status_code == 201
    return response.json()


@pytest.mark.integration
def test_create_post_derives_media_order_from_media_ids(
    client,
    db_session,
    api_prefix,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(
        db_session,
        owner_id=user.id,
        visibility=TripVisibility.PUBLIC,
    )
    place = create_place(db_session)
    first_media = create_media(
        db_session,
        storage_path='media/first.jpg',
        created_by=user.id,
    )
    second_media = create_media(
        db_session,
        storage_path='media/second.jpg',
        created_by=user.id,
    )

    response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=_auth_headers(user),
        json={
            'title': 'Kyoto arrival',
            'body': 'Today we reached Kyoto...',
            'location': _place_location(place),
            'occurred_at': OCCURRED_AT,
            'media_ids': [str(second_media.id), str(first_media.id)],
            'publish': False,
        },
    )

    assert response.status_code == 201
    payload = response.json()
    assert payload['title'] == 'Kyoto arrival'
    assert payload['body'] == 'Today we reached Kyoto...'
    assert payload['occurred_at'] == OCCURRED_AT_RESPONSE
    assert payload['published_at'] is None
    assert payload['location']['name'] == place.name
    assert payload['location']['latitude'] == place.latitude
    assert payload['location']['longitude'] == place.longitude
    assert [item['id'] for item in payload['media']] == [
        str(second_media.id),
        str(first_media.id),
    ]
    assert payload['bubble_media_id'] == str(second_media.id)

    links = list(
        db_session.execute(
            select(PostMedia).where(PostMedia.post_id == uuid.UUID(payload['id']))
        )
        .scalars()
        .all()
    )
    assert {link.media_id: link.sort_order for link in links} == {
        second_media.id: 0,
        first_media.id: 1,
    }
    post = db_session.get(Post, uuid.UUID(payload['id']))
    assert post.bubble_media_id == second_media.id


@pytest.mark.integration
def test_post_bubble_media_selection_and_removal_fallback(
    client,
    db_session,
    api_prefix,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(db_session, owner_id=user.id)
    place = create_place(db_session)
    first_media = create_media(
        db_session,
        storage_path='media/bubble-first.jpg',
        created_by=user.id,
    )
    selected_media = create_media(
        db_session,
        storage_path='media/bubble-selected.jpg',
        created_by=user.id,
    )
    unrelated_media = create_media(
        db_session,
        storage_path='media/bubble-unrelated.jpg',
        created_by=user.id,
    )
    headers = _auth_headers(user)

    create_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=headers,
        json={
            'title': 'Bubble selection',
            'body': 'Choose a marker image separately from gallery order.',
            'location': _place_location(place),
            'occurred_at': OCCURRED_AT,
            'media_ids': [str(first_media.id), str(selected_media.id)],
            'bubble_media_id': str(selected_media.id),
        },
    )

    assert create_response.status_code == 201
    created = create_response.json()
    assert created['bubble_media_id'] == str(selected_media.id)

    change_response = client.patch(
        f'{api_prefix}/trips/{trip.id}/posts/{created["id"]}',
        headers={**headers, 'If-Match': '"0"'},
        json={'bubble_media_id': str(first_media.id)},
    )

    assert change_response.status_code == 200
    changed = change_response.json()
    assert changed['revision'] == 1
    assert changed['bubble_media_id'] == str(first_media.id)

    remove_selected_response = client.patch(
        f'{api_prefix}/trips/{trip.id}/posts/{created["id"]}',
        headers={**headers, 'If-Match': '"1"'},
        json={'media_ids': [str(selected_media.id)]},
    )

    assert remove_selected_response.status_code == 200
    removed = remove_selected_response.json()
    assert removed['revision'] == 2
    assert removed['bubble_media_id'] == str(selected_media.id)

    invalid_selection_response = client.patch(
        f'{api_prefix}/trips/{trip.id}/posts/{created["id"]}',
        headers={**headers, 'If-Match': '"2"'},
        json={'bubble_media_id': str(unrelated_media.id)},
    )

    assert invalid_selection_response.status_code == 422
    assert invalid_selection_response.json()['detail'] == (
        'Bubble media must belong to the post media gallery'
    )


@pytest.mark.integration
@pytest.mark.parametrize('publish', [False, True])
@pytest.mark.parametrize('include_media_ids', [False, True])
def test_create_post_without_media(
    client,
    db_session,
    api_prefix,
    publish,
    include_media_ids,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(db_session, owner_id=user.id, visibility=TripVisibility.PUBLIC)
    place = create_place(db_session)
    body = {
        'title': 'A quiet day',
        'body': 'A story without photos.',
        'location': _place_location(place),
        'occurred_at': OCCURRED_AT,
        'publish': publish,
    }
    if include_media_ids:
        body['media_ids'] = []

    response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=_auth_headers(user),
        json=body,
    )
    assert response.status_code == 201
    created = response.json()
    assert created['media'] == []
    assert created['bubble_media_id'] is None
    assert (created['published_at'] is not None) == publish
    post = db_session.get(Post, uuid.UUID(created['id']))
    assert post.bubble_media_id is None
    assert post.media_links == []

    for suffix in ('', '/timeline'):
        listed = client.get(
            f'{api_prefix}/trips/{trip.id}/posts{suffix}',
            headers=_auth_headers(user),
            params={'status': 'all'},
        )
        assert listed.status_code == 200
        payload = listed.json()
        listed_post = payload['entries'][0]['post'] if suffix else payload['items'][0]
        assert listed_post['media'] == []
        assert listed_post['bubble_media_id'] is None


@pytest.mark.integration
def test_post_can_remove_all_media_publish_and_add_media_later(
    client,
    db_session,
    api_prefix,
) -> None:
    owner = create_user(db_session, password='PostsPass123!')
    editor = create_user(db_session, password='PostsPass123!')
    trip = create_trip(db_session, owner_id=owner.id, visibility=TripVisibility.PUBLIC)
    add_trip_member(
        db_session, trip_id=trip.id, user_id=editor.id, role=TripRole.MEMBER
    )
    place = create_place(db_session)
    created = _create_post(
        client,
        db_session,
        api_prefix,
        trip_id=trip.id,
        user=owner,
        place=place,
        title='Text journal',
        occurred_at=OCCURRED_AT,
        publish=False,
    )
    post_url = f'{api_prefix}/trips/{trip.id}/posts/{created["id"]}'
    headers = _auth_headers(editor)
    removed = client.patch(
        post_url,
        headers={**headers, 'If-Match': '"0"'},
        json={'media_ids': []},
    )
    assert removed.status_code == 200
    assert removed.json()['media'] == []
    assert removed.json()['bubble_media_id'] is None
    assert db_session.get(Post, uuid.UUID(created['id'])).media_links == []

    edited = client.patch(
        post_url,
        headers={**headers, 'If-Match': '"1"'},
        json={'body': 'Updated without attaching media.'},
    )
    assert edited.status_code == 200
    assert edited.json()['bubble_media_id'] is None
    published = client.post(
        f'{post_url}/publish',
        headers={**_auth_headers(owner), 'If-Match': '"2"'},
    )
    assert published.status_code == 200
    assert published.json()['published_at'] is not None
    assert published.json()['bubble_media_id'] is None
    public_post = client.get(post_url)
    assert public_post.status_code == 200
    assert public_post.json()['media'] == []

    media = create_media(
        db_session, storage_path='media/added-later.jpg', created_by=editor.id
    )
    added = client.patch(
        post_url,
        headers={**headers, 'If-Match': '"3"'},
        json={'media_ids': [str(media.id)], 'bubble_media_id': None},
    )
    assert added.status_code == 200
    assert added.json()['bubble_media_id'] == str(media.id)
    assert [item['id'] for item in added.json()['media']] == [str(media.id)]

    invalid = client.patch(
        post_url,
        headers={**headers, 'If-Match': '"4"'},
        json={'media_ids': [], 'bubble_media_id': str(media.id)},
    )
    assert invalid.status_code == 422
    assert (
        invalid.json()['detail'] == 'Bubble media must belong to the post media gallery'
    )
    unchanged = client.get(post_url)
    assert unchanged.json()['revision'] == 4
    assert unchanged.json()['bubble_media_id'] == str(media.id)


@pytest.mark.integration
def test_create_post_requires_title(client, db_session, api_prefix) -> None:
    user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(db_session, owner_id=user.id)
    place = create_place(db_session)

    response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=_auth_headers(user),
        json={
            'body': 'Missing title',
            'location': _place_location(place),
            'occurred_at': OCCURRED_AT,
            'media_ids': [],
        },
    )

    assert response.status_code == 422


@pytest.mark.integration
def test_list_posts_without_auth_returns_only_published_public_posts(
    client,
    db_session,
    api_prefix,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(
        db_session,
        owner_id=user.id,
        visibility=TripVisibility.PUBLIC,
    )
    place = create_place(db_session)
    headers = _auth_headers(user)
    media = create_media(
        db_session,
        storage_path='media/list-post.jpg',
        created_by=user.id,
    )

    draft_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=headers,
        json={
            'title': 'Draft notes',
            'body': 'Draft notes',
            'location': _place_location(place),
            'occurred_at': '2026-06-28T09:00:00+00:00',
            'media_ids': [str(media.id)],
        },
    )
    published_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=headers,
        json={
            'title': 'Published notes',
            'body': 'Published notes',
            'location': _place_location(place),
            'occurred_at': '2026-06-27T09:00:00+00:00',
            'media_ids': [str(media.id)],
            'publish': True,
        },
    )
    list_response = client.get(f'{api_prefix}/trips/{trip.id}/posts')

    assert draft_response.status_code == 201
    assert published_response.status_code == 201
    assert list_response.status_code == 200
    payload = list_response.json()
    assert payload['total'] == 1
    assert [item['body'] for item in payload['items']] == ['Published notes']


@pytest.mark.integration
def test_list_posts_orders_by_occurred_at_by_default(
    client,
    db_session,
    api_prefix,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(
        db_session,
        owner_id=user.id,
        visibility=TripVisibility.PUBLIC,
    )
    place = create_place(db_session)
    headers = _auth_headers(user)
    media = create_media(
        db_session,
        storage_path='media/ordered-post.jpg',
        created_by=user.id,
    )

    for body, occurred_at in [
        ('Morning train', '2026-06-28T08:00:00+00:00'),
        ('Late dinner', '2026-06-28T20:00:00+00:00'),
        ('Previous day walk', '2026-06-27T12:00:00+00:00'),
    ]:
        response = client.post(
            f'{api_prefix}/trips/{trip.id}/posts',
            headers=headers,
            json={
                'title': body,
                'body': body,
                'location': _place_location(place),
                'occurred_at': occurred_at,
                'media_ids': [str(media.id)],
                'publish': True,
            },
        )
        assert response.status_code == 201

    response = client.get(f'{api_prefix}/trips/{trip.id}/posts')

    assert response.status_code == 200
    assert [item['body'] for item in response.json()['items']] == [
        'Late dinner',
        'Morning train',
        'Previous day walk',
    ]


@pytest.mark.integration
def test_post_timeline_returns_backend_routes_in_chronological_order(
    client,
    db_session,
    api_prefix,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(
        db_session,
        owner_id=user.id,
        visibility=TripVisibility.PUBLIC,
    )
    lisbon = create_place(
        db_session,
        name='Lisbon',
        latitude=38.7223,
        longitude=-9.1393,
        country_code='PT',
        region='Lisbon',
        full_name='Lisbon, Portugal',
    )
    porto = create_place(
        db_session,
        name='Porto',
        latitude=41.1579,
        longitude=-8.6291,
        country_code='PT',
        region='Porto',
        full_name='Porto, Portugal',
    )
    madrid = create_place(
        db_session,
        name='Madrid',
        latitude=40.4168,
        longitude=-3.7038,
        country_code='ES',
        region='Madrid',
        full_name='Madrid, Spain',
    )

    _create_post(
        client,
        db_session,
        api_prefix,
        trip_id=trip.id,
        user=user,
        place=porto,
        title='Porto',
        occurred_at='2026-08-13T10:42:00+00:00',
        publish=True,
    )
    _create_post(
        client,
        db_session,
        api_prefix,
        trip_id=trip.id,
        user=user,
        place=madrid,
        title='Madrid',
        occurred_at='2026-08-14T12:42:00+00:00',
        publish=True,
    )
    _create_post(
        client,
        db_session,
        api_prefix,
        trip_id=trip.id,
        user=user,
        place=lisbon,
        title='Lisbon',
        occurred_at='2026-08-13T08:10:00+00:00',
        publish=True,
    )

    response = client.get(f'{api_prefix}/trips/{trip.id}/posts/timeline')

    assert response.status_code == 200
    body = response.json()
    assert body['opening_route'] is None
    timeline = body['entries']
    assert [entry['post']['title'] for entry in timeline] == [
        'Lisbon',
        'Porto',
        'Madrid',
    ]
    assert timeline[0]['route_after'] == {
        'duration_seconds': 9120,
        'segments': [
            {
                'travel_mode': 'UNKNOWN',
                'visible_to_members_only': False,
                'source': 'POST_CONNECTOR',
                'edit': None,
                'geometry': {
                    'type': 'LineString',
                    'coordinates': [[-9.1393, 38.7223], [-8.6291, 41.1579]],
                },
            }
        ],
    }
    assert timeline[1]['route_after']['duration_seconds'] == 93600
    assert timeline[1]['route_after']['segments'][0]['geometry']['coordinates'] == [
        [-8.6291, 41.1579],
        [-3.7038, 40.4168],
    ]
    assert timeline[2]['route_after'] is None


@pytest.mark.integration
def test_post_timeline_builds_routes_only_between_visible_posts(
    client,
    db_session,
    api_prefix,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(
        db_session,
        owner_id=user.id,
        visibility=TripVisibility.PUBLIC,
    )
    first_place = create_place(
        db_session,
        name='First',
        latitude=10,
        longitude=20,
    )
    draft_place = create_place(
        db_session,
        name='Draft',
        latitude=30,
        longitude=40,
    )
    final_place = create_place(
        db_session,
        name='Final',
        latitude=50,
        longitude=60,
    )
    _create_post(
        client,
        db_session,
        api_prefix,
        trip_id=trip.id,
        user=user,
        place=first_place,
        title='Published first',
        occurred_at='2026-08-13T08:00:00+00:00',
        publish=True,
    )
    _create_post(
        client,
        db_session,
        api_prefix,
        trip_id=trip.id,
        user=user,
        place=draft_place,
        title='Hidden draft',
        occurred_at='2026-08-13T09:00:00+00:00',
        publish=False,
    )
    _create_post(
        client,
        db_session,
        api_prefix,
        trip_id=trip.id,
        user=user,
        place=final_place,
        title='Published final',
        occurred_at='2026-08-13T10:00:00+00:00',
        publish=True,
    )

    public_response = client.get(f'{api_prefix}/trips/{trip.id}/posts/timeline')
    member_response = client.get(
        f'{api_prefix}/trips/{trip.id}/posts/timeline?status=all',
        headers=_auth_headers(user),
    )

    assert public_response.status_code == 200
    public_body = public_response.json()
    assert public_body['opening_route'] is None
    public_timeline = public_body['entries']
    assert [entry['post']['title'] for entry in public_timeline] == [
        'Published first',
        'Published final',
    ]
    assert public_timeline[0]['route_after']['duration_seconds'] == 7200
    assert public_timeline[0]['route_after']['segments'][0]['geometry'][
        'coordinates'
    ] == [[20.0, 10.0], [60.0, 50.0]]

    assert member_response.status_code == 200
    member_timeline = member_response.json()['entries']
    assert [entry['post']['title'] for entry in member_timeline] == [
        'Published first',
        'Hidden draft',
        'Published final',
    ]
    assert [
        entry['route_after']['duration_seconds'] for entry in member_timeline[:-1]
    ] == [3600, 3600]


@pytest.mark.integration
def test_post_timeline_handles_empty_and_private_trips(
    client,
    db_session,
    api_prefix,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(
        db_session,
        owner_id=user.id,
        visibility=TripVisibility.PRIVATE,
    )

    unauthorized_response = client.get(f'{api_prefix}/trips/{trip.id}/posts/timeline')
    owner_response = client.get(
        f'{api_prefix}/trips/{trip.id}/posts/timeline?status=all',
        headers=_auth_headers(user),
    )

    assert unauthorized_response.status_code == 404
    assert owner_response.status_code == 200
    assert owner_response.json() == {'opening_route': None, 'entries': [], 'flight_journeys': []}


@pytest.mark.integration
def test_post_timeline_recomputes_after_post_mutations(
    client,
    db_session,
    api_prefix,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(
        db_session,
        owner_id=user.id,
        visibility=TripVisibility.PUBLIC,
    )
    first_place = create_place(
        db_session,
        name='First',
        latitude=1,
        longitude=2,
    )
    second_place = create_place(
        db_session,
        name='Second',
        latitude=3,
        longitude=4,
    )
    moved_place = create_place(
        db_session,
        name='Moved',
        latitude=5,
        longitude=6,
    )
    first_post = _create_post(
        client,
        db_session,
        api_prefix,
        trip_id=trip.id,
        user=user,
        place=first_place,
        title='First',
        occurred_at='2026-08-13T08:00:00+00:00',
        publish=True,
    )
    second_post = _create_post(
        client,
        db_session,
        api_prefix,
        trip_id=trip.id,
        user=user,
        place=second_place,
        title='Second',
        occurred_at='2026-08-13T10:00:00+00:00',
        publish=True,
    )
    headers = _auth_headers(user)

    update_response = client.patch(
        f'{api_prefix}/trips/{trip.id}/posts/{first_post["id"]}',
        headers={**headers, 'If-Match': f'"{first_post["revision"]}"'},
        json={
            'location': _place_location(moved_place),
            'occurred_at': '2026-08-13T12:00:00+00:00',
        },
    )
    updated_timeline_response = client.get(
        f'{api_prefix}/trips/{trip.id}/posts/timeline'
    )

    assert update_response.status_code == 200
    updated_timeline = updated_timeline_response.json()['entries']
    assert [entry['post']['title'] for entry in updated_timeline] == [
        'Second',
        'First',
    ]
    assert updated_timeline[0]['route_after']['duration_seconds'] == 7200
    assert updated_timeline[0]['route_after']['segments'][0]['geometry'][
        'coordinates'
    ] == [[4.0, 3.0], [6.0, 5.0]]

    unpublish_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts/{first_post["id"]}/unpublish',
        headers={
            **headers,
            'If-Match': f'"{update_response.json()["revision"]}"',
        },
    )
    published_timeline_response = client.get(
        f'{api_prefix}/trips/{trip.id}/posts/timeline'
    )

    assert unpublish_response.status_code == 200
    published_entries = published_timeline_response.json()['entries']
    assert [entry['post']['id'] for entry in published_entries] == [second_post['id']]
    assert published_entries[0]['route_after'] is None


@pytest.mark.integration
def test_post_timeline_uses_post_id_to_break_equal_timestamp_ties(
    client,
    db_session,
    api_prefix,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(
        db_session,
        owner_id=user.id,
        visibility=TripVisibility.PUBLIC,
    )
    place = create_place(db_session)
    posts = [
            _create_post(
                client,
                db_session,
                api_prefix,
            trip_id=trip.id,
            user=user,
            place=place,
            title=title,
            occurred_at='2026-08-13T08:00:00+00:00',
            publish=True,
        )
        for title in ('Same time A', 'Same time B')
    ]

    response = client.get(f'{api_prefix}/trips/{trip.id}/posts/timeline')

    assert response.status_code == 200
    timeline = response.json()['entries']
    assert [entry['post']['id'] for entry in timeline] == sorted(
        post['id'] for post in posts
    )
    assert timeline[0]['route_after']['duration_seconds'] == 0


@pytest.mark.integration
def test_create_post_with_coordinates_preserves_coordinates_and_uses_place_metadata(
    client,
    db_session,
    api_prefix,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(db_session, owner_id=user.id)
    place = create_place(
        db_session,
        name='Eindhoven',
        latitude=51.44164,
        longitude=5.46972,
        country_code='NL',
        region='North Brabant',
        full_name='Eindhoven, North Brabant, The Netherlands',
    )
    media = create_media(
        db_session,
        storage_path='media/eindhoven-post.jpg',
        created_by=user.id,
    )

    response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=_auth_headers(user),
        json={
            'title': 'Near Eindhoven',
            'body': 'Close to Eindhoven',
            'location': {
                'latitude': 51.44,
                'longitude': 5.47,
            },
            'occurred_at': OCCURRED_AT,
            'media_ids': [str(media.id)],
        },
    )

    assert response.status_code == 201
    location = response.json()['location']
    assert location['name'] == place.name
    assert location['latitude'] == 51.44
    assert location['longitude'] == 5.47
    assert location['country_code'] == 'NL'
    assert location['region'] == 'North Brabant'
    assert location['full_name'] == 'Eindhoven, North Brabant, The Netherlands'


@pytest.mark.integration
def test_create_post_with_coordinates_uses_unknown_location_when_no_place_matches(
    client,
    db_session,
    api_prefix,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(db_session, owner_id=user.id)
    media = create_media(
        db_session,
        storage_path='media/unknown-location-post.jpg',
        created_by=user.id,
    )

    response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=_auth_headers(user),
        json={
            'title': 'Middle of nowhere',
            'body': 'Middle of nowhere',
            'location': {
                'latitude': 0.1,
                'longitude': 0.2,
            },
            'occurred_at': OCCURRED_AT,
            'media_ids': [str(media.id)],
        },
    )

    assert response.status_code == 201
    location = response.json()['location']
    assert location['name'] == 'Unknown location'
    assert location['latitude'] == 0.1
    assert location['longitude'] == 0.2
    assert location['country_code'] == 'ZZ'
    assert location['region'] == 'Unknown'
    assert location['full_name'] == 'Unknown location'


@pytest.mark.integration
def test_update_post_replaces_and_reorders_media_ids(
    client,
    db_session,
    api_prefix,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(db_session, owner_id=user.id)
    place = create_place(db_session)
    first_media = create_media(
        db_session,
        storage_path='media/update-first.jpg',
        created_by=user.id,
    )
    second_media = create_media(
        db_session,
        storage_path='media/update-second.jpg',
        created_by=user.id,
    )
    third_media = create_media(
        db_session,
        storage_path='media/update-third.jpg',
        created_by=user.id,
    )
    headers = _auth_headers(user)

    create_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=headers,
        json={
            'title': 'Before',
            'body': 'Before',
            'location': _place_location(place),
            'occurred_at': OCCURRED_AT,
            'media_ids': [str(first_media.id), str(second_media.id)],
        },
    )
    post_id = create_response.json()['id']

    update_response = client.patch(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}',
        headers={**headers, 'If-Match': '"0"'},
        json={
            'title': 'After',
            'body': 'After',
            'occurred_at': '2026-06-30T08:15:00+00:00',
            'media_ids': [str(third_media.id), str(first_media.id)],
        },
    )

    assert create_response.status_code == 201
    assert update_response.status_code == 200
    payload = update_response.json()
    assert payload['title'] == 'After'
    assert payload['body'] == 'After'
    assert payload['occurred_at'] == '2026-06-30T08:15:00Z'
    assert [item['id'] for item in payload['media']] == [
        str(third_media.id),
        str(first_media.id),
    ]


@pytest.mark.integration
def test_post_update_allows_any_member_with_update_permission(
    client,
    db_session,
    api_prefix,
) -> None:
    owner = create_user(db_session, password='PostsPass123!')
    author = create_user(db_session, password='PostsPass123!')
    other_member = create_user(db_session, password='PostsPass123!')
    trip = create_trip(db_session, owner_id=owner.id)
    add_trip_member(
        db_session,
        trip_id=trip.id,
        user_id=author.id,
        role=TripRole.MEMBER,
    )
    add_trip_member(
        db_session,
        trip_id=trip.id,
        user_id=other_member.id,
        role=TripRole.MEMBER,
    )
    place = create_place(db_session)
    author_media = create_media(
        db_session,
        storage_path='media/author-draft.jpg',
        created_by=author.id,
    )

    create_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=_auth_headers(author),
        json={
            'title': 'Author draft',
            'body': 'Author draft',
            'location': _place_location(place),
            'occurred_at': OCCURRED_AT,
            'media_ids': [str(author_media.id)],
        },
    )
    post_id = create_response.json()['id']

    other_member_response = client.patch(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}',
        headers={**_auth_headers(other_member), 'If-Match': '"0"'},
        json={'body': 'Other member edit'},
    )
    owner_response = client.patch(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}',
        headers={
            **_auth_headers(owner),
            'If-Match': f'"{other_member_response.json()["revision"]}"',
        },
        json={'body': 'Owner edit'},
    )

    assert create_response.status_code == 201
    assert other_member_response.status_code == 200
    assert owner_response.status_code == 200
    assert owner_response.json()['body'] == 'Owner edit'


@pytest.mark.integration
def test_create_post_validates_media_ids(
    client,
    db_session,
    api_prefix,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    another_user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(db_session, owner_id=user.id)
    place = create_place(db_session)
    owned_media = create_media(
        db_session,
        storage_path='media/owned.jpg',
        created_by=user.id,
    )
    other_user_media = create_media(
        db_session,
        storage_path='media/other-user.jpg',
        created_by=another_user.id,
    )
    headers = _auth_headers(user)

    duplicate_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=headers,
        json={
            'title': 'Duplicate media',
            'body': 'Duplicate media',
            'location': _place_location(place),
            'occurred_at': OCCURRED_AT,
            'media_ids': [str(owned_media.id), str(owned_media.id)],
        },
    )
    ownership_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=headers,
        json={
            'title': 'Other media',
            'body': 'Other media',
            'location': _place_location(place),
            'occurred_at': OCCURRED_AT,
            'media_ids': [str(other_user_media.id)],
        },
    )

    assert duplicate_response.status_code == 400
    assert ownership_response.status_code == 403


@pytest.mark.integration
def test_create_post_returns_not_found_for_missing_media(
    client,
    db_session,
    api_prefix,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(db_session, owner_id=user.id)
    place = create_place(db_session)

    response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=_auth_headers(user),
        json={
            'title': 'Missing media',
            'body': 'Missing media',
            'location': _place_location(place),
            'occurred_at': OCCURRED_AT,
            'media_ids': [str(uuid.uuid4())],
        },
    )

    assert response.status_code == 404


@pytest.mark.integration
def test_private_trip_posts_return_not_found_without_membership(
    client,
    db_session,
    api_prefix,
) -> None:
    owner = create_user(db_session, password='PostsPass123!')
    trip = create_trip(
        db_session,
        owner_id=owner.id,
        visibility=TripVisibility.PRIVATE,
    )
    place = create_place(db_session)
    media = create_media(
        db_session,
        storage_path='media/private-post.jpg',
        created_by=owner.id,
    )
    create_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=_auth_headers(owner),
        json={
            'title': 'Private post',
            'body': 'Private post',
            'location': _place_location(place),
            'occurred_at': OCCURRED_AT,
            'media_ids': [str(media.id)],
            'publish': True,
        },
    )

    list_response = client.get(f'{api_prefix}/trips/{trip.id}/posts')
    get_response = client.get(
        f'{api_prefix}/trips/{trip.id}/posts/{create_response.json()["id"]}'
    )

    assert create_response.status_code == 201
    assert list_response.status_code == 404
    assert get_response.status_code == 404


@pytest.mark.integration
def test_share_link_reads_private_published_posts_but_not_drafts(
    client,
    db_session,
    api_prefix,
) -> None:
    owner = create_user(db_session, password='PostsPass123!')
    trip = create_trip(
        db_session,
        owner_id=owner.id,
        visibility=TripVisibility.PRIVATE,
    )
    place = create_place(db_session)
    media = create_media(
        db_session,
        storage_path='media/shared-post.jpg',
        created_by=owner.id,
    )
    owner_headers = _auth_headers(owner)
    draft_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=owner_headers,
        json={
            'title': 'Hidden draft',
            'body': 'Hidden draft',
            'location': _place_location(place),
            'occurred_at': OCCURRED_AT,
            'media_ids': [str(media.id)],
        },
    )
    published_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=owner_headers,
        json={
            'title': 'Shared published post',
            'body': 'Shared published post',
            'location': _place_location(place),
            'occurred_at': OCCURRED_AT,
            'media_ids': [str(media.id)],
            'publish': True,
        },
    )
    link_response = client.post(
        f'{api_prefix}/trips/{trip.id}/share-links',
        headers=owner_headers,
        json={'label': 'Readers'},
    )
    share_headers = {'X-Trip-Share-Token': link_response.json()['token']}

    list_response = client.get(
        f'{api_prefix}/trips/{trip.id}/posts?status=all',
        headers=share_headers,
    )
    get_published_response = client.get(
        f'{api_prefix}/trips/{trip.id}/posts/{published_response.json()["id"]}',
        headers=share_headers,
    )
    get_draft_response = client.get(
        f'{api_prefix}/trips/{trip.id}/posts/{draft_response.json()["id"]}',
        headers=share_headers,
    )

    assert draft_response.status_code == 201
    assert published_response.status_code == 201
    assert link_response.status_code == 201
    assert list_response.status_code == 200
    assert [item['body'] for item in list_response.json()['items']] == [
        'Shared published post'
    ]
    assert get_published_response.status_code == 200
    assert get_draft_response.status_code == 404


@pytest.mark.integration
def test_share_link_comments_identify_only_the_presented_link_as_author(
    client,
    db_session,
    api_prefix,
) -> None:
    owner = create_user(db_session, password='PostsPass123!')
    trip = create_trip(
        db_session,
        owner_id=owner.id,
        visibility=TripVisibility.PRIVATE,
    )
    place = create_place(db_session)
    owner_headers = _auth_headers(owner)
    post = _create_post(
        client,
        db_session,
        api_prefix,
        trip_id=trip.id,
        user=owner,
        place=place,
        title='Shared discussion',
        occurred_at=OCCURRED_AT,
        publish=True,
    )

    first_link = client.post(
        f'{api_prefix}/trips/{trip.id}/share-links',
        headers=owner_headers,
        json={'label': 'First reader', 'display_name': 'Alex'},
    ).json()
    second_link = client.post(
        f'{api_prefix}/trips/{trip.id}/share-links',
        headers=owner_headers,
        json={'label': 'Second reader', 'display_name': 'Blair'},
    ).json()
    first_headers = {'X-Trip-Share-Token': first_link['token']}
    second_headers = {'X-Trip-Share-Token': second_link['token']}
    comments_url = f'{api_prefix}/trips/{trip.id}/posts/{post["id"]}/comments'

    first_comment = client.post(
        comments_url,
        headers=first_headers,
        json={'body': 'Comment from Alex'},
    )
    second_comment = client.post(
        comments_url,
        headers=second_headers,
        json={'body': 'Comment from Blair'},
    )
    viewed_by_first = client.get(comments_url, headers=first_headers)
    viewed_by_second = client.get(comments_url, headers=second_headers)
    viewed_by_owner = client.get(comments_url, headers=owner_headers)

    assert first_comment.status_code == 201
    assert first_comment.json()['authored_by_viewer'] is True
    assert second_comment.status_code == 201
    assert second_comment.json()['authored_by_viewer'] is True
    assert viewed_by_first.status_code == 200
    assert {
        item['body']: item['authored_by_viewer']
        for item in viewed_by_first.json()['items']
    } == {'Comment from Alex': True, 'Comment from Blair': False}
    assert viewed_by_second.status_code == 200
    assert {
        item['body']: item['authored_by_viewer']
        for item in viewed_by_second.json()['items']
    } == {'Comment from Alex': False, 'Comment from Blair': True}
    assert viewed_by_owner.status_code == 200
    assert all(
        item['authored_by_viewer'] is False for item in viewed_by_owner.json()['items']
    )
    assert all(item['can_delete'] is True for item in viewed_by_owner.json()['items'])


@pytest.mark.integration
def test_permanently_deleting_share_link_cascades_only_its_social_data(
    client,
    db_session,
    api_prefix,
) -> None:
    owner = create_user(db_session, password='PostsPass123!')
    member = create_user(db_session, password='PostsPass123!')
    trip = create_trip(
        db_session,
        owner_id=owner.id,
        visibility=TripVisibility.PRIVATE,
    )
    add_trip_member(db_session, trip_id=trip.id, user_id=member.id)
    place = create_place(db_session)
    owner_headers = _auth_headers(owner)
    member_headers = _auth_headers(member)
    post = _create_post(
        client,
        db_session,
        api_prefix,
        trip_id=trip.id,
        user=owner,
        place=place,
        title='Link activity cleanup',
        occurred_at=OCCURRED_AT,
        publish=True,
    )
    first_link = client.post(
        f'{api_prefix}/trips/{trip.id}/share-links',
        headers=owner_headers,
        json={'label': 'Delete me', 'display_name': 'First guest'},
    ).json()
    second_link = client.post(
        f'{api_prefix}/trips/{trip.id}/share-links',
        headers=owner_headers,
        json={'label': 'Keep me', 'display_name': 'Second guest'},
    ).json()
    first_headers = {'X-Trip-Share-Token': first_link['token']}
    second_headers = {'X-Trip-Share-Token': second_link['token']}
    post_url = f'{api_prefix}/trips/{trip.id}/posts/{post["id"]}'
    like_url = f'{post_url}/like'
    comments_url = f'{post_url}/comments'

    for headers in (first_headers, second_headers, member_headers):
        like_response = client.put(like_url, headers=headers)
        assert like_response.status_code == 200
    for headers, body in (
        (first_headers, 'Delete this comment'),
        (second_headers, 'Keep the other link comment'),
        (member_headers, 'Keep the user comment'),
    ):
        comment_response = client.post(
            comments_url,
            headers=headers,
            json={'body': body},
        )
        assert comment_response.status_code == 201

    revoke_response = client.patch(
        f'{api_prefix}/trips/{trip.id}/share-links/{first_link["id"]}',
        headers=owner_headers,
        json={'revoked': True},
    )
    after_revoke = client.get(post_url, headers=owner_headers)
    delete_response = client.delete(
        f'{api_prefix}/trips/{trip.id}/share-links/{first_link["id"]}',
        headers=owner_headers,
    )
    after_delete = client.get(post_url, headers=owner_headers)
    comments_after_delete = client.get(comments_url, headers=owner_headers)
    remaining_links = client.get(
        f'{api_prefix}/trips/{trip.id}/share-links',
        headers=owner_headers,
    )

    assert revoke_response.status_code == 200
    assert after_revoke.status_code == 200
    assert after_revoke.json()['social']['like_count'] == 3
    assert after_revoke.json()['social']['comment_count'] == 3
    assert delete_response.status_code == 204
    assert after_delete.status_code == 200
    assert after_delete.json()['social']['like_count'] == 2
    assert after_delete.json()['social']['comment_count'] == 2
    assert comments_after_delete.status_code == 200
    assert {item['body'] for item in comments_after_delete.json()['items']} == {
        'Keep the other link comment',
        'Keep the user comment',
    }
    assert remaining_links.status_code == 200
    assert [item['id'] for item in remaining_links.json()] == [second_link['id']]


@pytest.mark.integration
def test_update_post_translates_media_validation_errors(
    client,
    db_session,
    api_prefix,
) -> None:
    user = create_user(db_session, password='PostsPass123!')
    another_user = create_user(db_session, password='PostsPass123!')
    trip = create_trip(db_session, owner_id=user.id)
    place = create_place(db_session)
    owned_media = create_media(
        db_session,
        storage_path='media/update-owned.jpg',
        created_by=user.id,
    )
    other_user_media = create_media(
        db_session,
        storage_path='media/update-other-user.jpg',
        created_by=another_user.id,
    )
    headers = _auth_headers(user)
    create_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=headers,
        json={
            'title': 'Before media validation',
            'body': 'Before media validation',
            'location': _place_location(place),
            'occurred_at': OCCURRED_AT,
            'media_ids': [str(owned_media.id)],
        },
    )
    post_id = create_response.json()['id']

    duplicate_response = client.patch(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}',
        headers={**headers, 'If-Match': '"0"'},
        json={'media_ids': [str(owned_media.id), str(owned_media.id)]},
    )
    ownership_response = client.patch(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}',
        headers={**headers, 'If-Match': '"0"'},
        json={'media_ids': [str(other_user_media.id)]},
    )
    missing_response = client.patch(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}',
        headers={**headers, 'If-Match': '"0"'},
        json={'media_ids': [str(uuid.uuid4())]},
    )

    assert create_response.status_code == 201
    assert duplicate_response.status_code == 400
    assert ownership_response.status_code == 403
    assert missing_response.status_code == 404


@pytest.mark.integration
def test_publish_unpublish_and_delete_post_endpoints(
    client,
    db_session,
    api_prefix,
) -> None:
    owner = create_user(db_session, password='PostsPass123!')
    author = create_user(db_session, password='PostsPass123!')
    other_member = create_user(db_session, password='PostsPass123!')
    trip = create_trip(db_session, owner_id=owner.id)
    add_trip_member(db_session, trip_id=trip.id, user_id=author.id)
    add_trip_member(db_session, trip_id=trip.id, user_id=other_member.id)
    place = create_place(db_session)
    media = create_media(
        db_session,
        storage_path='media/publish-post.jpg',
        created_by=author.id,
    )
    create_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=_auth_headers(author),
        json={
            'title': 'Publish me',
            'body': 'Publish me',
            'location': _place_location(place),
            'occurred_at': OCCURRED_AT,
            'media_ids': [str(media.id)],
        },
    )
    post_id = create_response.json()['id']

    forbidden_publish_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}/publish',
        headers={**_auth_headers(other_member), 'If-Match': '"0"'},
    )
    publish_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}/publish',
        headers={**_auth_headers(owner), 'If-Match': '"0"'},
    )
    unpublish_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}/unpublish',
        headers={
            **_auth_headers(author),
            'If-Match': f'"{publish_response.json()["revision"]}"',
        },
    )
    forbidden_delete_response = client.delete(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}',
        headers={
            **_auth_headers(other_member),
            'If-Match': f'"{unpublish_response.json()["revision"]}"',
        },
    )
    delete_response = client.delete(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}',
        headers={
            **_auth_headers(owner),
            'If-Match': f'"{unpublish_response.json()["revision"]}"',
        },
    )
    missing_publish_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}/publish',
        headers={**_auth_headers(owner), 'If-Match': '"2"'},
    )

    assert create_response.status_code == 201
    assert forbidden_publish_response.status_code == 403
    assert publish_response.status_code == 200
    assert publish_response.json()['published_at'] is not None
    assert unpublish_response.status_code == 200
    assert unpublish_response.json()['published_at'] is None
    assert forbidden_delete_response.status_code == 403
    assert delete_response.status_code == 204
    assert missing_publish_response.status_code == 404


@pytest.mark.integration
def test_post_author_display_and_self_like_restriction(
    client,
    db_session,
    api_prefix,
) -> None:
    author = create_user(
        db_session,
        password='PostsPass123!',
        username='alex-smith',
        first_name='Alex',
        last_name='Smith',
    )
    other_member = create_user(
        db_session,
        password='PostsPass123!',
        username='other-member',
    )
    avatar = create_media(
        db_session,
        storage_path='media/post-author.jpg',
        created_by=author.id,
    )
    author.profile.profile_picture_media_id = avatar.id
    trip = create_trip(db_session, owner_id=author.id)
    add_trip_member(db_session, trip_id=trip.id, user_id=other_member.id)
    place = create_place(db_session)
    db_session.commit()

    create_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts',
        headers=_auth_headers(author),
        json={
            'title': 'Authored post',
            'body': 'Written by Alex',
            'location': _place_location(place),
            'occurred_at': OCCURRED_AT,
            'media_ids': [str(avatar.id)],
            'publish': True,
        },
    )
    post_id = create_response.json()['id']
    self_like_response = client.put(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}/like',
        headers=_auth_headers(author),
    )
    self_comment_response = client.post(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}/comments',
        headers=_auth_headers(author),
        json={'body': 'An author follow-up'},
    )
    comments_for_other_member = client.get(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}/comments',
        headers=_auth_headers(other_member),
    )
    other_get_response = client.get(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}',
        headers=_auth_headers(other_member),
    )
    other_like_response = client.put(
        f'{api_prefix}/trips/{trip.id}/posts/{post_id}/like',
        headers=_auth_headers(other_member),
    )

    assert create_response.status_code == 201
    assert create_response.json()['author'] == {
        'id': str(author.id),
        'username': 'alex-smith',
        'first_name': 'Alex',
        'last_name': 'Smith',
        'profile_picture': create_response.json()['author']['profile_picture'],
    }
    assert create_response.json()['author']['profile_picture']['id'] == str(avatar.id)
    assert create_response.json()['social']['can_interact'] is True
    assert create_response.json()['social']['can_like'] is False
    assert self_like_response.status_code == 403
    assert self_like_response.json()['detail'] == 'You cannot like your own post.'
    assert self_comment_response.status_code == 201
    assert self_comment_response.json()['authored_by_viewer'] is True
    assert self_comment_response.json()['author']['user']['profile_picture'][
        'id'
    ] == str(avatar.id)
    assert comments_for_other_member.status_code == 200
    assert comments_for_other_member.json()['items'][0]['authored_by_viewer'] is False
    assert other_get_response.status_code == 200
    assert other_get_response.json()['social']['can_like'] is True
    assert other_like_response.status_code == 200
    assert other_like_response.json()['like_count'] == 1
    assert other_like_response.json()['viewer_has_liked'] is True


@pytest.mark.integration
def test_comment_replies_likes_and_subtree_delete(
    client, db_session, api_prefix
) -> None:
    author = create_user(db_session, password='PostsPass123!')
    reader = create_user(db_session, password='PostsPass123!')
    trip = create_trip(db_session, owner_id=author.id)
    add_trip_member(db_session, trip_id=trip.id, user_id=reader.id)
    post = _create_post(
        client,
        db_session,
        api_prefix,
        trip_id=trip.id,
        user=author,
        place=create_place(db_session),
        title='Nested discussion',
        occurred_at=OCCURRED_AT,
        publish=True,
    )
    author_headers = _auth_headers(author)
    reader_headers = _auth_headers(reader)
    comments_url = f'{api_prefix}/trips/{trip.id}/posts/{post["id"]}/comments'
    root = client.post(comments_url, headers=author_headers, json={'body': 'Root'})
    reply = client.post(
        comments_url,
        headers=reader_headers,
        json={'body': 'Reply', 'parent_comment_id': root.json()['id']},
    )
    like_url = f'{comments_url}/{reply.json()["id"]}/like'
    first_like = client.put(like_url, headers=author_headers)
    repeated_like = client.put(like_url, headers=author_headers)
    page = client.get(comments_url, headers=author_headers)
    deleted = client.delete(
        f'{comments_url}/{root.json()["id"]}', headers=author_headers
    )

    assert root.status_code == 201
    assert reply.status_code == 201
    assert reply.json()['parent_comment_id'] == root.json()['id']
    assert first_like.status_code == 200
    assert repeated_like.json()['like_count'] == 1
    assert page.status_code == 200
    assert page.json()['items'][0]['reply_count'] == 1
    assert page.json()['items'][0]['replies'][0]['body'] == 'Reply'
    assert deleted.status_code == 200
    assert deleted.json()['deleted_comment_count'] == 2
    assert deleted.json()['social']['comment_count'] == 0


@pytest.mark.integration
def test_root_comments_are_paginated_oldest_first(
    client, db_session, api_prefix
) -> None:
    author = create_user(db_session, password='PostsPass123!')
    trip = create_trip(db_session, owner_id=author.id)
    post = _create_post(
        client,
        db_session,
        api_prefix,
        trip_id=trip.id,
        user=author,
        place=create_place(db_session),
        title='Ordered comments',
        occurred_at=OCCURRED_AT,
        publish=True,
    )
    headers = _auth_headers(author)
    comments_url = f'{api_prefix}/trips/{trip.id}/posts/{post["id"]}/comments'
    created = [
        client.post(comments_url, headers=headers, json={'body': body}).json()
        for body in ('First', 'Second', 'Third')
    ]

    first_page = client.get(
        comments_url, headers=headers, params={'page_size': 2}
    ).json()
    second_page = client.get(
        comments_url,
        headers=headers,
        params={'page_size': 2, 'cursor': first_page['next_cursor']},
    ).json()

    assert [item['id'] for item in first_page['items']] == [
        created[0]['id'],
        created[1]['id'],
    ]
    assert [item['id'] for item in second_page['items']] == [created[2]['id']]
    assert second_page['next_cursor'] is None
