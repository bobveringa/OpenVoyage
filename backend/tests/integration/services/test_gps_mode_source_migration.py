import uuid
from datetime import datetime, timezone
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import text

from factories.trips import create_trip
from factories.users import create_user

MIGRATION = 'c8e0a2f4b617'
START = datetime(2026, 8, 14, 8, 0, tzinfo=timezone.utc)


def _config(engine) -> Config:
    root = Path(__file__).resolve().parents[3]
    config = Config(str(root / 'alembic.ini'))
    config.set_main_option('script_location', str(root / 'app/alembic'))
    config.set_main_option('sqlalchemy.url', engine.url.render_as_string(hide_password=False))
    return config


def test_upgrade_marks_existing_phone_modes_as_user(engine, db_session) -> None:
    owner = create_user(db_session, password='TrackPass123!')
    trip = create_trip(db_session, owner_id=owner.id)
    db_session.commit()
    config = _config(engine)
    command.downgrade(config, f'{MIGRATION}-1')

    phone, flight = uuid.uuid4(), uuid.uuid4()
    samples = {
        'walk': (phone, 'WALK'),
        'unknown': (phone, 'UNKNOWN'),
        'flight': (flight, 'FLIGHT'),
    }
    with engine.begin() as connection:
        for session_id, source in ((phone, 'MOBILE_GPS'), (flight, 'FLIGHT_TRACK')):
            connection.execute(
                text(
                    'INSERT INTO gps_tracking_sessions (id, source, trip_id, started_at, ended_at) '
                    'VALUES (:id, :source, :trip, :start, :start)'
                ),
                {'id': session_id, 'source': source, 'trip': trip.id, 'start': START},
            )
        for index, (name, (session_id, mode)) in enumerate(samples.items()):
            connection.execute(
                text(
                    'INSERT INTO gps_track_samples (id, trip_id, session_id, recorded_at, latitude, '
                    'longitude, travel_mode) VALUES (:id, :trip, :session, :at, 51.5, 5.5, :mode)'
                ),
                {
                    'id': uuid.uuid5(uuid.NAMESPACE_DNS, name),
                    'trip': trip.id,
                    'session': session_id,
                    'at': START.replace(minute=index),
                    'mode': mode,
                },
            )
    command.upgrade(config, 'head')

    with engine.connect() as connection:
        sources = {
            name: connection.execute(
                text('SELECT travel_mode_source, activity FROM gps_track_samples WHERE id = :id'),
                {'id': uuid.uuid5(uuid.NAMESPACE_DNS, name)},
            ).one()
            for name in samples
        }
    assert sources == {
        'walk': ('USER', None),
        'unknown': ('AUTO', None),
        'flight': ('AUTO', None),
    }
