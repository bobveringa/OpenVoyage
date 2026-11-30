"""Detect transport modes on phone recordings made before detection existed.

Run once per environment after the ``travel_mode_source`` migration. Each
recording is refreshed in its own transaction, under its trip's lock, exactly as
an upload would refresh it; modes set by people (``USER``) are never touched.
A second run changes nothing.

Usage:
    python scripts/backfill_travel_modes.py [--trip-id ID] [--dry-run]
"""

from __future__ import annotations

import argparse
import sys
import uuid
from collections import Counter
from pathlib import Path


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--trip-id', type=uuid.UUID, help='Only this trip.')
    parser.add_argument(
        '--dry-run',
        action='store_true',
        help='Report how many samples would change per mode, without saving.',
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))

    from sqlalchemy import select
    from sqlalchemy.orm import Session

    from core.db import get_engine
    from models.database.gps_tracking import GpsTrackingSession, GpsTrackSample
    from services.gps.privacy_zone_service import GpsPrivacyZoneService
    from services.gps.tracking_service import GpsTrackingService
    from services.trip_access import lock_trip

    def modes(db: Session, session_id: uuid.UUID) -> dict[uuid.UUID, str]:
        return dict(
            db.execute(
                select(GpsTrackSample.id, GpsTrackSample.travel_mode).where(
                    GpsTrackSample.session_id == session_id
                )
            ).all()
        )

    changes: Counter[str] = Counter()
    changed_sessions = 0
    with Session(get_engine()) as db:
        query = (
            select(GpsTrackingSession.id, GpsTrackingSession.trip_id)
            .where(
                GpsTrackingSession.source == 'MOBILE_GPS',
                GpsTrackingSession.deleted_at.is_(None),
            )
            .order_by(GpsTrackingSession.started_at, GpsTrackingSession.id)
        )
        if args.trip_id is not None:
            query = query.where(GpsTrackingSession.trip_id == args.trip_id)
        recordings = db.execute(query).all()
        db.rollback()

        for session_id, trip_id in recordings:
            service = GpsTrackingService(db, GpsPrivacyZoneService(db))
            lock_trip(db, trip_id)
            before = modes(db, session_id)
            service._refresh_derived_tracks_for_sessions({session_id})
            after = modes(db, session_id)
            session_changes = Counter(
                mode for sample_id, mode in after.items() if before.get(sample_id) != mode
            )
            if session_changes:
                changed_sessions += 1
                changes.update(session_changes)
            if args.dry_run:
                db.rollback()
            else:
                db.commit()

    verb = 'Would change' if args.dry_run else 'Changed'
    print(f'Recordings checked: {len(recordings)}; with changes: {changed_sessions}')
    print(f'{verb} {sum(changes.values())} samples:')
    for mode, count in sorted(changes.items()):
        print(f'  {mode:<11} {count}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
