from __future__ import annotations

import base64
import binascii
import json
import logging
import uuid
from bisect import bisect_left, bisect_right
from dataclasses import dataclass, replace
from datetime import datetime, timedelta

from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.orm import Session

from models.api.geojson import GeoJsonLineString
from models.api.posts import (
    PostTimelineRouteSegmentEdit,
    PostTimelineRouteSegmentResponse,
)
from models.api.tracking import (
    MAX_POST_CANDIDATES,
    TrackSampleModeChange,
    TrackSampleRequest,
    TrackSessionModeRequest,
    TrackingSessionCreateRequest,
    TrackingSessionEndRequest,
    TrackSessionPointsReplaceRequest,
)
from models.database.base import utcnow
from models.database.posts import Post
from models.database.gps_tracking import GpsTrackingSession, GpsTrackSample
from models.database.travel import TravelMode
from models.database.user import User, UserRole
from services.gps.edit_geometry import (
    distance,
    insertion_area,
    move_area_radius,
)
from models.database.trips import Trip, TripMember
from services.gps.derived_track import (
    SessionTrackPoint,
    derive_session_track,
)
from services.gps.geometry import simplify_line_indices
from services.gps.mode_inference import MAX_HOP_S, ModePoint, infer_travel_modes
from services.gps.privacy_zone_service import GpsPrivacyZoneService
from services.trip_access import get_membership, get_trip_read_access, lock_trip
from services.trip_authorization import TripPermission, role_has_permission
from services.trip_errors import TripNotFoundError

logger = logging.getLogger(__name__)

# Clock-skew fix (see private/implementation-specs/clock-skew-fix.md): the
# client now corrects every outgoing timestamp by a measured device→server
# offset before this bound is ever checked, so the residual error left over
# is only measurement noise, not raw clock skew. This absorbs that residual
# (Date-header second quantisation, RTT asymmetry, quartz drift over a long
# session) — it is deliberately far too small to mask a genuinely wrong
# clock, which after correction is off by minutes or hours, not seconds.
SAMPLE_TIME_TOLERANCE = timedelta(seconds=5)


class TrackingPermissionError(Exception):
    """Raised when a trip reader lacks a tracking permission."""


class TrackingSessionNotFoundError(Exception):
    """Raised when a session does not exist in this trip."""


class TrackingSessionConflictError(Exception):
    """Raised when a session lifecycle action or upload conflicts with stored state."""


class FlightRecordingActiveError(TrackingSessionConflictError):
    pass


class TrackingSessionDeletedError(TrackingSessionConflictError):
    """A retained session identity must never be recreated."""


class FlightSessionModeError(TrackingSessionConflictError):
    """Flight recordings carry their own mode; it cannot be changed."""


class TrackingValidationError(Exception):
    """Raised when a tracking request is semantically invalid."""


class TrackSampleNotFoundError(Exception):
    """Raised when a referenced sample is not a retained point in this trip."""


class InvalidCursorError(Exception):
    """Raised when a keyset cursor cannot be decoded."""


@dataclass(frozen=True)
class SampleBatchResult:
    accepted: int
    filtered: int
    duplicates: int
    discarded: int
    session_ended_at: datetime | None = None


@dataclass(frozen=True)
class SessionSummary:
    session: GpsTrackingSession
    sample_count: int
    created: bool = True


@dataclass(frozen=True)
class _Anchor:
    """One chronological point on the map: a post location or a GPS point."""

    sort_key: tuple
    recorded_at: datetime
    latitude: float
    longitude: float
    travel_mode: TravelMode | None
    is_post: bool
    session_id: uuid.UUID | None = None
    accuracy_meters: float | None = None
    speed_mps: float | None = None
    sample_id: uuid.UUID | None = None
    # A long stay or a post candidate. Simplification must keep these even when
    # they are collinear with the route, so a marker never sits off the line.
    is_semantic_marker: bool = False
    source: str = 'MOBILE_GPS'

    @property
    def id(self) -> uuid.UUID:
        """Expose a GPS anchor's sample id to candidate-selection helpers."""
        if self.sample_id is None:
            raise ValueError('Post anchors do not have a GPS sample id')
        return self.sample_id


@dataclass(frozen=True)
class TimelineGeometry:
    """Everything the post timeline needs from the GPS side.

    ``carries_unbounded_open_geometry`` drives ``Cache-Control: no-store``: it
    is set when the response contains geometry that no visible post bounds from
    above, which is the only geometry that can disclose a present position.
    """

    opening_segments: list[PostTimelineRouteSegmentResponse] | None
    transition_segments: dict[int, list[PostTimelineRouteSegmentResponse]]
    final_segments: list[PostTimelineRouteSegmentResponse] | None
    carries_unbounded_open_geometry: bool


class GpsTrackingService:
    """Owns tracking sessions, retained points, and timeline geometry."""

    def __init__(self, db: Session, privacy_zones: GpsPrivacyZoneService) -> None:
        self.db = db
        self.privacy_zones = privacy_zones

    # ------------------------------------------------------------------
    # Sessions
    # ------------------------------------------------------------------
    def upload_session_state(
        self,
        *,
        trip_id: uuid.UUID,
        session_id: uuid.UUID,
        current_user_id: uuid.UUID,
        issuing: bool = False,
    ) -> GpsTrackingSession | None:
        if issuing:
            self._require_trip_permission(
                trip_id=trip_id,
                user_id=current_user_id,
                permission=TripPermission.MANAGE_TRACKING,
            )
        else:
            self._require_membership(trip_id=trip_id, user_id=current_user_id)
        self._lock_trip(trip_id)
        row = self.db.get(GpsTrackingSession, session_id, populate_existing=True)
        if row is not None:
            if row.trip_id != trip_id:
                raise TrackingSessionConflictError('Session belongs to another trip')
            self._require_mobile(row)
            if row.recorded_by_user_id != current_user_id:
                raise TrackingPermissionError(
                    'Only the recorder may reconcile this session'
                )
            if issuing and row.deleted_at is not None:
                raise TrackingSessionDeletedError('This recording was deleted.')
        return row

    def list_sessions(
        self,
        *,
        trip_id: uuid.UUID,
        current_user_id: uuid.UUID,
    ) -> list[SessionSummary]:
        self._require_trip_permission(
            trip_id=trip_id,
            user_id=current_user_id,
            permission=TripPermission.GET_TRACKING,
        )
        sessions = list(
            self.db.execute(
                select(GpsTrackingSession)
                .where(
                    GpsTrackingSession.trip_id == trip_id,
                    GpsTrackingSession.deleted_at.is_(None),
                )
                .order_by(
                    GpsTrackingSession.started_at.asc(),
                    GpsTrackingSession.id.asc(),
                )
            )
            .scalars()
            .all()
        )
        if not sessions:
            return []

        # One grouped count for the whole page, never one query per session.
        counts = dict(
            self.db.execute(
                select(GpsTrackSample.session_id, func.count())
                .where(
                    GpsTrackSample.session_id.in_([session.id for session in sessions])
                )
                .group_by(GpsTrackSample.session_id)
            ).all()
        )
        return [
            SessionSummary(session=session, sample_count=counts.get(session.id, 0))
            for session in sessions
        ]

    def create_session(
        self,
        *,
        trip_id: uuid.UUID,
        session_id: uuid.UUID,
        current_user_id: uuid.UUID,
        payload: TrackingSessionCreateRequest,
    ) -> SessionSummary:
        """Create a tracking session with a client-generated id."""
        self._require_trip_permission(
            trip_id=trip_id,
            user_id=current_user_id,
            permission=TripPermission.MANAGE_TRACKING,
        )
        if payload.ended_at is not None and payload.ended_at < payload.started_at:
            raise TrackingValidationError('ended_at must not precede started_at')

        self._lock_trip(trip_id)
        existing = self.db.get(GpsTrackingSession, session_id, populate_existing=True)
        if existing is not None:
            if existing.trip_id != trip_id:
                raise TrackingSessionConflictError(
                    f'Session belongs to another trip: {session_id}'
                )
            self._require_mobile(existing)
            if existing.recorded_by_user_id != current_user_id:
                raise TrackingPermissionError('Only the recorder may retry creation')
            if existing.deleted_at is not None:
                raise TrackingSessionDeletedError('This recording was deleted.')
            if existing.started_at != payload.started_at:
                raise TrackingSessionConflictError('Session start time differs')
            return SessionSummary(
                existing, self._count_samples(session_id), created=False
            )

        self._require_no_overlap(
            trip_id=trip_id,
            session_id=session_id,
            started_at=payload.started_at,
            ended_at=payload.ended_at,
        )
        session = GpsTrackingSession(
            id=session_id,
            trip_id=trip_id,
            recorded_by_user_id=current_user_id,
            started_at=payload.started_at,
            ended_at=payload.ended_at,
        )
        self.db.add(session)
        self.db.commit()
        return SessionSummary(session=session, sample_count=0)

    def end_session(
        self,
        *,
        trip_id: uuid.UUID,
        session_id: uuid.UUID,
        current_user_id: uuid.UUID,
        payload: TrackingSessionEndRequest,
    ) -> SessionSummary:
        """Close a recording once; repeated end requests preserve that cutoff."""
        user = self.db.get(User, current_user_id)
        if user is not None and user.role == UserRole.ADMIN:
            self._require_trip(trip_id)
        else:
            self._require_trip_permission(
                trip_id=trip_id,
                user_id=current_user_id,
                permission=TripPermission.MANAGE_TRACKING,
            )
        self._lock_trip(trip_id)
        existing = self.db.get(GpsTrackingSession, session_id, populate_existing=True)
        if existing is None:
            raise TrackingSessionNotFoundError(f'Session not found: {session_id}')
        if existing.trip_id != trip_id:
            raise TrackingSessionConflictError(
                f'Session belongs to another trip: {session_id}'
            )
        if existing.source in ('FLIGHT_ESTIMATE', 'FLIGHT_TRACK'):
            self._require_trip_permission(
                trip_id=trip_id,
                user_id=current_user_id,
                permission=TripPermission.MANAGE_TRACKING,
            )
        else:
            self._require_session_controller(existing, current_user_id)
        if existing.deleted_at is not None:
            raise TrackingSessionDeletedError('This recording was deleted.')
        if existing.source in ('FLIGHT_ESTIMATE', 'FLIGHT_TRACK'):
            from services.gps.flight_tracking_service import FlightTrackingService
            FlightTrackingService(self.db).cancel_final(existing)
        # Offline end retries must never extend a remotely stopped recording.
        if existing.ended_at is not None:
            if existing.source in ('FLIGHT_ESTIMATE', 'FLIGHT_TRACK'):
                self.db.commit()
            return SessionSummary(
                session=existing, sample_count=self._count_samples(session_id)
            )
        if payload.ended_at < existing.started_at:
            raise TrackingValidationError('ended_at must not precede started_at')

        resolved_end = self._end_with_final_sample(session_id, payload.ended_at)

        if resolved_end != existing.ended_at:
            self._require_no_overlap(
                trip_id=trip_id,
                session_id=session_id,
                started_at=existing.started_at,
                ended_at=resolved_end,
                source=existing.source,
            )
            existing.ended_at = resolved_end
            if existing.source in ('FLIGHT_ESTIMATE', 'FLIGHT_TRACK'):
                from services.gps.flight_tracking_service import FlightTrackingService

                FlightTrackingService(self.db).stop(existing, 'MANUAL')
            self.db.add(existing)
            # Closing a session settles its final point and any journey that was
            # still under way, so its candidates change on the way out.
            self._refresh_session_derived_track(existing)
            self.db.commit()
        return SessionSummary(
            session=existing,
            sample_count=self._count_samples(session_id),
        )

    def _end_with_final_sample(self, session_id: uuid.UUID, ended_at):
        """Move the end of a closing session past its final buffered fix."""
        newest_sample = self.db.scalar(
            select(func.max(GpsTrackSample.recorded_at)).where(
                GpsTrackSample.session_id == session_id
            )
        )
        return max(ended_at, newest_sample) if newest_sample is not None else ended_at

    def _require_session_controller(self, session, user_id):
        user = self.db.get(User, user_id)
        if session.recorded_by_user_id != user_id and (
            user is None or user.role != UserRole.ADMIN
        ):
            raise TrackingPermissionError(
                'Only the recording owner or an admin can stop this session'
            )

    def stop_session(self, *, trip_id, session_id, current_user_id):
        self._get_session(trip_id=trip_id, session_id=session_id)
        return self.end_session(
            trip_id=trip_id,
            session_id=session_id,
            current_user_id=current_user_id,
            payload=TrackingSessionEndRequest(ended_at=utcnow()),
        )

    def replace_session_points(
        self,
        *,
        trip_id,
        session_id,
        current_user_id,
        payload: TrackSessionPointsReplaceRequest,
    ):
        self._require_trip_permission(
            trip_id=trip_id,
            user_id=current_user_id,
            permission=TripPermission.MANAGE_TRACKING,
        )
        self._lock_trip(trip_id)
        session = self._get_session(trip_id=trip_id, session_id=session_id)
        self._require_editable(session)
        rows = list(
            self.db.scalars(
                select(GpsTrackSample)
                .where(GpsTrackSample.session_id == session_id)
                .order_by(GpsTrackSample.recorded_at, GpsTrackSample.id)
            )
        )
        by_id = {row.id: row for row in rows}
        zones = self.privacy_zones.list_trip_member_zone_coordinates(trip_id=trip_id)

        def check_privacy(lat, lon):
            if session.source not in ('FLIGHT_ESTIMATE', 'FLIGHT_TRACK') and self.privacy_zones.is_within_any_zone(
                latitude=lat, longitude=lon, zones=zones
            ):
                raise TrackingValidationError(
                    'Edited points cannot be placed inside a privacy zone'
                )

        requested_ids = [point.id for point in payload.points if point.id is not None]
        if any(point_id not in by_id for point_id in requested_ids):
            raise TrackingSessionConflictError(
                'Point was deleted or belongs to another session; reload the recording'
            )
        original_indexes = {row.id: index for index, row in enumerate(rows)}
        requested_indexes = [original_indexes[point_id] for point_id in requested_ids]
        if requested_indexes != sorted(requested_indexes):
            raise TrackingValidationError(
                'Existing points must remain in recorded order'
            )

        # Validate the complete replacement before mutating ORM objects.
        positions = {r.id: (r.latitude, r.longitude) for r in rows}
        replacements = {
            point.id: point for point in payload.points if point.id is not None
        }
        for row_index, row in enumerate(rows):
            replacement = replacements.get(row.id)
            if replacement is None:
                continue
            point_id = row.id
            target = (replacement.latitude, replacement.longitude)
            connections = [
                (rows[index].latitude, rows[index].longitude)
                for index in (row_index - 1, row_index + 1)
                if 0 <= index < len(rows)
            ]
            move_radius = move_area_radius(positions[point_id], connections)
            if distance(positions[point_id], target) > move_radius + 0.001:
                raise TrackingValidationError(
                    'Point is outside its allowed connection-aware movement area'
                )
            if target != positions[point_id]:
                check_privacy(*target)
            positions[point_id] = target

        additions = []
        index = 0
        while index < len(payload.points):
            if payload.points[index].id is not None:
                index += 1
                continue
            start = index
            while index < len(payload.points) and payload.points[index].id is None:
                index += 1
            if start == 0 or index == len(payload.points):
                raise TrackingSessionConflictError(
                    'New points must be placed between existing points'
                )
            before_id = payload.points[start - 1].id
            after_id = payload.points[index].id
            if before_id is None or after_id is None:
                raise TrackingSessionConflictError('Invalid point placement')
            before_row, after_row = by_id[before_id], by_id[after_id]
            # Inserted points belong to the stretch they sit in, so a point added
            # inside a USER TRAIN stretch doesn't split it. AUTO ones are
            # re-classified by the refresh below.
            inserted = payload.points[start:index]
            interval = (after_row.recorded_at - before_row.recorded_at) / (
                len(inserted) + 1
            )
            if interval <= timedelta(0):
                raise TrackingValidationError(
                    'These points are too close in time to insert between them'
                )
            for offset, point in enumerate(inserted, start=1):
                target = (point.latitude, point.longitude)
                center, radius = insertion_area(
                    positions[before_id], positions[after_id]
                )
                if distance(target, center) > radius + 0.001:
                    raise TrackingValidationError(
                        'Inserted point is outside the allowed connection area'
                    )
                check_privacy(*target)
                additions.append(
                    GpsTrackSample(
                        id=uuid.uuid4(),
                        trip_id=trip_id,
                        session_id=session_id,
                        recorded_at=before_row.recorded_at + interval * offset,
                        latitude=point.latitude,
                        longitude=point.longitude,
                        travel_mode=before_row.travel_mode,
                        travel_mode_source=before_row.travel_mode_source,
                    )
                )
        for row in rows:
            replacement = replacements.get(row.id)
            if replacement is None:
                self.db.delete(row)
            else:
                row.latitude, row.longitude = replacement.latitude, replacement.longitude
        self.db.add_all(additions)
        self.db.flush()
        self._refresh_session_derived_track(session)
        self.db.commit()

    def _count_samples(self, session_id: uuid.UUID) -> int:
        return self.db.execute(
            select(func.count())
            .select_from(GpsTrackSample)
            .where(GpsTrackSample.session_id == session_id)
        ).scalar_one()

    def delete_session(
        self,
        *,
        trip_id: uuid.UUID,
        session_id: uuid.UUID,
        current_user_id: uuid.UUID,
    ) -> None:
        self._require_trip_permission(
            trip_id=trip_id,
            user_id=current_user_id,
            permission=TripPermission.MANAGE_TRACKING,
        )
        self._lock_trip(trip_id)
        session = self._get_session(trip_id=trip_id, session_id=session_id)
        self.db.execute(
            delete(GpsTrackSample).where(GpsTrackSample.session_id == session_id)
        )
        session.deleted_at = utcnow()
        if session.source in ('FLIGHT_ESTIMATE', 'FLIGHT_TRACK'):
            session.ended_at = session.ended_at or max(session.started_at, utcnow())
            from services.gps.flight_tracking_service import FlightTrackingService

            FlightTrackingService(self.db).stop(session, 'MANUAL')
        self.db.commit()

    def close_open_sessions_of_recorder(self, user_id: uuid.UUID) -> None:
        """End a departing user's recordings, which nobody else may stop.

        An open session occupies all time from its start, so one left behind
        would block every later recording in its trip. The caller holds the
        trip locks and commits.
        """
        sessions = self.db.scalars(
            select(GpsTrackingSession).where(
                GpsTrackingSession.recorded_by_user_id == user_id,
                GpsTrackingSession.source == 'MOBILE_GPS',
                GpsTrackingSession.ended_at.is_(None),
                GpsTrackingSession.deleted_at.is_(None),
            )
        ).all()
        for session in sessions:
            session.ended_at = self._end_with_final_sample(
                session.id, max(utcnow(), session.started_at)
            )
            self._refresh_session_derived_track(session)
        self.db.flush()

    # ------------------------------------------------------------------
    # Sample ingestion
    # ------------------------------------------------------------------
    def upload_samples(
        self,
        *,
        trip_id: uuid.UUID,
        session_id: uuid.UUID,
        current_user_id: uuid.UUID,
        samples: list[TrackSampleRequest],
    ) -> SampleBatchResult:
        # Upload is gated on being the recorder, not on a role, but the
        # recorder must still be a current trip owner or member.
        self._require_membership(trip_id=trip_id, user_id=current_user_id)

        self._lock_trip(trip_id)
        session = self.db.get(GpsTrackingSession, session_id, populate_existing=True)
        if session is not None and session.trip_id != trip_id:
            raise TrackingSessionConflictError(
                f'Session belongs to another trip: {session_id}'
            )
        if session is None:
            # Not an error the client should give up on: the batch may simply
            # have overtaken the session creation request.
            raise TrackingSessionNotFoundError(f'Session not found: {session_id}')
        self._require_mobile(session)
        if (
            session.recorded_by_user_id is None
            or session.recorded_by_user_id != current_user_id
        ):
            raise TrackingPermissionError(
                'Only the recording user may upload samples to this session'
            )
        if session.deleted_at is not None:
            raise TrackingSessionDeletedError('This recording was deleted.')

        # SAMPLE_TIME_TOLERANCE is applied symmetrically at both ends — see
        # its own docstring for why a small, named margin belongs here
        # instead of either a zero-margin comparison or a minutes-wide one.
        # Both bounds are inclusive once the tolerance is folded in: a sample
        # landing exactly on the tolerance edge is as legitimate as one a
        # microsecond inside it.
        lower_bound = session.started_at - SAMPLE_TIME_TOLERANCE
        upper_bound = (
            session.ended_at if session.ended_at is not None else utcnow()
        ) + SAMPLE_TIME_TOLERANCE

        submitted_ids = [sample.id for sample in samples]
        stored = list(
            self.db.execute(
                select(GpsTrackSample).where(GpsTrackSample.id.in_(submitted_ids))
            )
            .scalars()
            .all()
        )
        duplicate_ids: set[uuid.UUID] = set()
        for row in stored:
            if row.session_id != session_id:
                raise TrackingSessionConflictError(
                    f'Sample id already belongs to another session: {row.id}'
                )
            duplicate_ids.add(row.id)

        zones = self.privacy_zones.list_trip_member_zone_coordinates(trip_id=trip_id)

        accepted = 0
        filtered = 0
        duplicates = 0
        discarded = 0

        for sample in samples:
            # Bucket order matters. A retained point is never re-examined, so
            # the duplicate check runs before the privacy test; otherwise a
            # retry of a stored point would be reported as filtered while its
            # row sat untouched and the client's reconciliation would drift.
            if sample.id in duplicate_ids:
                duplicates += 1
                continue
            if not self._within_session_bounds(
                sample.recorded_at, lower_bound, upper_bound
            ):
                discarded += 1
                # C8: the two directions have unrelated causes (a device
                # clock still wrong despite correction vs. a Stop that
                # stranded a backlog past ended_at — see §6) and unrelated
                # user-facing advice, so log which one this was rather than
                # only exposing one opaque counter to the client.
                logger.info(
                    'Discarded GPS sample outside session bounds',
                    extra={
                        'direction': (
                            'before_start'
                            if sample.recorded_at < lower_bound
                            else 'after_end'
                        ),
                        'session_id': str(session_id),
                        'trip_id': str(trip_id),
                    },
                )
                continue
            if self.privacy_zones.is_within_any_zone(
                latitude=sample.latitude,
                longitude=sample.longitude,
                zones=zones,
            ):
                filtered += 1
                continue

            self.db.add(
                GpsTrackSample(
                    id=sample.id,
                    trip_id=trip_id,
                    session_id=session_id,
                    recorded_at=sample.recorded_at,
                    latitude=sample.latitude,
                    longitude=sample.longitude,
                    accuracy_meters=sample.accuracy_meters,
                    speed_mps=sample.speed_mps,
                    heading_degrees=sample.heading_degrees,
                    altitude_meters=sample.altitude_meters,
                    travel_mode=sample.travel_mode,
                    # Only old app installs with the recorder's mode picker
                    # send a mode; that was a person's choice.
                    travel_mode_source=(
                        'AUTO' if sample.travel_mode == TravelMode.UNKNOWN else 'USER'
                    ),
                    activity=sample.activity,
                )
            )
            accepted += 1

        if accepted:
            self.db.flush()
            self._refresh_session_derived_track(session)
        self.db.commit()
        return SampleBatchResult(
            accepted=accepted,
            filtered=filtered,
            duplicates=duplicates,
            discarded=discarded,
            session_ended_at=session.ended_at,
        )

    @staticmethod
    def _within_session_bounds(
        recorded_at: datetime,
        lower_bound: datetime,
        upper_bound: datetime,
    ) -> bool:
        return lower_bound <= recorded_at <= upper_bound

    # ------------------------------------------------------------------
    # Raw sample reads
    # ------------------------------------------------------------------
    def list_samples(
        self,
        *,
        trip_id: uuid.UUID,
        session_id: uuid.UUID,
        current_user_id: uuid.UUID,
        limit: int,
        cursor: str | None,
    ) -> tuple[list[GpsTrackSample], str | None]:
        self._require_trip_permission(
            trip_id=trip_id,
            user_id=current_user_id,
            permission=TripPermission.GET_TRACKING,
        )
        self._get_session(trip_id=trip_id, session_id=session_id)

        conditions = [GpsTrackSample.session_id == session_id]
        if cursor is not None:
            cursor_recorded_at, cursor_id = self._decode_cursor(cursor)
            conditions.append(
                or_(
                    GpsTrackSample.recorded_at > cursor_recorded_at,
                    (GpsTrackSample.recorded_at == cursor_recorded_at)
                    & (GpsTrackSample.id > cursor_id),
                )
            )

        rows = list(
            self.db.execute(
                select(GpsTrackSample)
                .where(*conditions)
                .order_by(
                    GpsTrackSample.recorded_at.asc(),
                    GpsTrackSample.id.asc(),
                )
                .limit(limit + 1)
            )
            .scalars()
            .all()
        )

        if len(rows) > limit:
            rows = rows[:limit]
            last = rows[-1]
            return rows, self._encode_cursor(last.recorded_at, last.id)
        return rows, None

    def list_post_candidates(
        self,
        *,
        trip_id: uuid.UUID,
        current_user_id: uuid.UUID,
    ) -> list[GpsTrackSample]:
        """Return a small, useful set of GPS samples for starting posts.

        The selection was made when the points were recorded, so this is an
        indexed read of an already-small set rather than a scan of the trip's
        whole history. Candidates are stored as required points of the display
        track, so a marker here can never float at a fix the drawn route has
        dropped. Both tracking-read and post-create permissions are required:
        timestamps are private tracking data, and the map only presents them as
        post actions.
        """
        self._require_trip_permission(
            trip_id=trip_id,
            user_id=current_user_id,
            permission=TripPermission.GET_TRACKING,
        )
        self._require_trip_permission(
            trip_id=trip_id,
            user_id=current_user_id,
            permission=TripPermission.CREATE_POST,
        )
        candidates = list(
            self.db.execute(
                select(GpsTrackSample)
                .where(
                    GpsTrackSample.trip_id == trip_id,
                    GpsTrackSample.is_post_candidate,
                )
                .order_by(
                    GpsTrackSample.recorded_at.asc(),
                    GpsTrackSample.session_id.asc(),
                    GpsTrackSample.id.asc(),
                )
            )
            .scalars()
            .all()
        )
        if len(candidates) <= MAX_POST_CANDIDATES:
            return candidates
        return self._thin_post_candidates(candidates)

    @staticmethod
    def _thin_post_candidates(
        candidates: list[GpsTrackSample],
    ) -> list[GpsTrackSample]:
        """Reduce a trip-wide candidate list to what the map can usefully show.

        Long stays are where a traveller actually spent time, so they survive
        ahead of ordinary route coverage. Only when they alone overflow the
        limit are they thinned against each other.
        """
        priority = [sample for sample in candidates if sample.is_long_stay]
        if len(priority) >= MAX_POST_CANDIDATES:
            return GpsTrackingService._uniformly_thin(priority, MAX_POST_CANDIDATES)

        regular = [sample for sample in candidates if not sample.is_long_stay]
        thinned = GpsTrackingService._uniformly_thin(
            regular,
            MAX_POST_CANDIDATES - len(priority),
        )
        kept = {sample.id for sample in (*priority, *thinned)}
        return [sample for sample in candidates if sample.id in kept]

    # ------------------------------------------------------------------
    # Derived track maintenance
    # ------------------------------------------------------------------
    def _refresh_session_derived_track(self, session: GpsTrackingSession) -> None:
        """Recompute and store one session's derived flags.

        This runs on the write path, inside the caller's transaction, so a read
        can never find a session's drawn track disagreeing with its points.

        The whole session is re-derived rather than only its new tail. A stop or
        a high-speed run is only recognisable once it has ended, so the last
        points of a batch routinely change what earlier ones mean, and an
        incremental update would have to keep enough suspended state to undo
        that anyway.
        """
        if session.source in ('FLIGHT_ESTIMATE', 'FLIGHT_TRACK'):
            self.db.execute(update(GpsTrackSample).where(GpsTrackSample.session_id == session.id).values(is_display_retained=True))
            return
        rows = self.db.execute(
            select(
                GpsTrackSample.id,
                GpsTrackSample.recorded_at,
                GpsTrackSample.latitude,
                GpsTrackSample.longitude,
                GpsTrackSample.accuracy_meters,
                GpsTrackSample.speed_mps,
                GpsTrackSample.travel_mode,
                GpsTrackSample.travel_mode_source,
                GpsTrackSample.activity,
                GpsTrackSample.is_long_stay,
                GpsTrackSample.is_post_candidate,
                GpsTrackSample.is_display_retained,
            )
            .where(GpsTrackSample.session_id == session.id)
            .order_by(
                GpsTrackSample.recorded_at.asc(),
                GpsTrackSample.id.asc(),
            )
        ).all()
        if not rows:
            return

        is_closed = session.ended_at is not None
        # Detection writes only AUTO samples, grouped by mode like the flag
        # writes below, so a batch that changes nothing writes nothing.
        detected = infer_travel_modes(
            [
                ModePoint(
                    id=row.id,
                    recorded_at=row.recorded_at,
                    latitude=row.latitude,
                    longitude=row.longitude,
                    accuracy_meters=row.accuracy_meters,
                    speed_mps=row.speed_mps,
                    activity=row.activity,
                    travel_mode=row.travel_mode,
                    travel_mode_source=row.travel_mode_source,
                )
                for row in rows
            ],
            is_closed=is_closed,
        )
        by_mode: dict[TravelMode, list[uuid.UUID]] = {}
        for sample_id, mode in detected.items():
            by_mode.setdefault(mode, []).append(sample_id)
        for mode, sample_ids in by_mode.items():
            self.db.execute(
                update(GpsTrackSample)
                .where(GpsTrackSample.id.in_(sample_ids))
                .values(travel_mode=mode, updated_at=utcnow())
            )

        derived = derive_session_track(
            [
                SessionTrackPoint(
                    id=row.id,
                    recorded_at=row.recorded_at,
                    latitude=row.latitude,
                    longitude=row.longitude,
                    accuracy_meters=row.accuracy_meters,
                    speed_mps=row.speed_mps,
                    # The new modes, so display simplification splits on them.
                    travel_mode=detected.get(row.id, row.travel_mode),
                )
                for row in rows
            ],
            is_closed=is_closed,
        )

        # Group by the flag triple actually wanted, so a batch that changes
        # nothing writes nothing and one that does costs at most eight
        # statements no matter how long the session is.
        by_flags: dict[tuple[bool, bool, bool], list[uuid.UUID]] = {}
        for row in rows:
            wanted = (
                row.id in derived.long_stay_ids,
                row.id in derived.post_candidate_ids,
                row.id in derived.display_retained_ids,
            )
            current = (
                row.is_long_stay,
                row.is_post_candidate,
                row.is_display_retained,
            )
            if wanted != current:
                by_flags.setdefault(wanted, []).append(row.id)

        for (long_stay, candidate, retained), sample_ids in by_flags.items():
            self.db.execute(
                update(GpsTrackSample)
                .where(GpsTrackSample.id.in_(sample_ids))
                .values(
                    is_long_stay=long_stay,
                    is_post_candidate=candidate,
                    is_display_retained=retained,
                )
            )

    def _refresh_derived_tracks_for_sessions(
        self,
        session_ids: set[uuid.UUID],
    ) -> None:
        """Refresh every named session that still exists."""
        if not session_ids:
            return
        sessions = (
            self.db.execute(
                select(GpsTrackingSession).where(GpsTrackingSession.id.in_(session_ids))
            )
            .scalars()
            .all()
        )
        for session in sessions:
            self._refresh_session_derived_track(session)

    @staticmethod
    def _uniformly_thin(
        samples: list[GpsTrackSample],
        limit: int,
    ) -> list[GpsTrackSample]:
        if len(samples) <= limit:
            return samples
        if limit == 1:
            return [samples[0]]
        step = (len(samples) - 1) / (limit - 1)
        return [samples[round(index * step)] for index in range(limit)]

    @staticmethod
    def _encode_cursor(recorded_at: datetime, sample_id: uuid.UUID) -> str:
        payload = json.dumps(
            {'r': recorded_at.isoformat(), 'i': str(sample_id)},
            separators=(',', ':'),
        )
        return base64.urlsafe_b64encode(payload.encode('utf-8')).decode('ascii')

    @staticmethod
    def _decode_cursor(cursor: str) -> tuple[datetime, uuid.UUID]:
        try:
            padding = '=' * (-len(cursor) % 4)
            raw = base64.urlsafe_b64decode(cursor + padding)
            payload = json.loads(raw.decode('utf-8'))
            return datetime.fromisoformat(payload['r']), uuid.UUID(payload['i'])
        except (
            binascii.Error,
            UnicodeDecodeError,
            json.JSONDecodeError,
            KeyError,
            TypeError,
            ValueError,
        ) as exc:
            raise InvalidCursorError('Cursor could not be decoded') from exc

    # ------------------------------------------------------------------
    # Bulk sample operations
    # ------------------------------------------------------------------
    def set_session_travel_mode(
        self,
        *,
        trip_id: uuid.UUID,
        session_id: uuid.UUID,
        current_user_id: uuid.UUID,
        payload: TrackSessionModeRequest,
    ) -> list[TrackSampleModeChange]:
        """Set, or hand back to detection, the mode of a range of one session.

        Returns every sample whose mode or source changed, including AUTO
        neighbours that detection re-derived.
        """
        self._require_trip_permission(
            trip_id=trip_id,
            user_id=current_user_id,
            permission=TripPermission.MANAGE_TRACKING,
        )
        self._lock_trip(trip_id)
        session = self.db.get(GpsTrackingSession, session_id, populate_existing=True)
        if session is None or session.trip_id != trip_id:
            raise TrackingSessionNotFoundError(f'Session not found: {session_id}')
        if session.deleted_at is not None:
            raise TrackingSessionDeletedError('This recording was deleted.')
        # Checked before anything that calls _require_editable, which cancels a
        # pending final flight track as a side effect.
        if session.source in ('FLIGHT_ESTIMATE', 'FLIGHT_TRACK'):
            raise FlightSessionModeError('Flight recordings keep their flight mode.')

        before = self._session_modes(session_id)
        index = {sample_id: position for position, sample_id in enumerate(before)}
        start_id = payload.from_sample_id or payload.after_sample_id
        if start_id not in index or payload.to_sample_id not in index:
            raise TrackSampleNotFoundError(
                'Every sample id must be a retained point in this recording'
            )
        start = index[start_id] + (0 if payload.from_sample_id else 1)
        end = index[payload.to_sample_id]
        if start > end:
            raise TrackingValidationError('The range is empty')

        mode, source = (
            (payload.travel_mode, 'USER')
            if payload.travel_mode is not None
            else (TravelMode.UNKNOWN, 'AUTO')
        )
        self.db.execute(
            update(GpsTrackSample)
            .where(GpsTrackSample.id.in_(list(before)[start : end + 1]))
            .values(travel_mode=mode, travel_mode_source=source, updated_at=utcnow())
        )
        # Mode splits the track into separately simplified stretches, so
        # changing it changes which points are drawn.
        self._refresh_session_derived_track(session)
        after = self._session_modes(session_id)
        self.db.commit()
        return [
            TrackSampleModeChange(
                id=sample_id,
                travel_mode=TravelMode(mode_and_source[0]),
                travel_mode_source=mode_and_source[1],
            )
            for sample_id, mode_and_source in after.items()
            if before.get(sample_id) != mode_and_source
        ]

    def _session_modes(self, session_id: uuid.UUID) -> dict[uuid.UUID, tuple[str, str]]:
        """``(mode, source)`` per sample, in sample order."""
        return {
            row.id: (row.travel_mode, row.travel_mode_source)
            for row in self.db.execute(
                select(
                    GpsTrackSample.id,
                    GpsTrackSample.travel_mode,
                    GpsTrackSample.travel_mode_source,
                )
                .where(GpsTrackSample.session_id == session_id)
                .order_by(GpsTrackSample.recorded_at.asc(), GpsTrackSample.id.asc())
            )
        }

    def delete_samples(
        self,
        *,
        trip_id: uuid.UUID,
        current_user_id: uuid.UUID,
        sample_ids: list[uuid.UUID],
    ) -> int:
        self._require_trip_permission(
            trip_id=trip_id,
            user_id=current_user_id,
            permission=TripPermission.MANAGE_TRACKING,
        )
        self._lock_trip(trip_id)
        affected_session_ids = self._require_all_samples_in_trip(
            trip_id=trip_id,
            sample_ids=sample_ids,
        )
        self.db.execute(
            delete(GpsTrackSample).where(
                GpsTrackSample.trip_id == trip_id,
                GpsTrackSample.id.in_(sample_ids),
            )
        )
        self._refresh_derived_tracks_for_sessions(affected_session_ids)
        self.db.commit()
        return len(sample_ids)

    def _require_all_samples_in_trip(
        self,
        *,
        trip_id: uuid.UUID,
        sample_ids: list[uuid.UUID],
    ) -> set[uuid.UUID]:
        """Reject the whole request unless every id is retained in this trip.

        The denormalized ``trip_id`` makes this a single indexed lookup with no
        session join, and one status for missing/deleted/other-trip ids keeps
        the endpoint from confirming another trip's samples.

        Returns:
            The sessions the named samples belong to, which are the ones whose
            derived track the caller is about to invalidate.
        """
        session_ids = set(
            self.db.execute(
                select(GpsTrackSample.session_id).where(
                    GpsTrackSample.trip_id == trip_id,
                    GpsTrackSample.id.in_(sample_ids),
                )
            )
            .scalars()
            .all()
        )
        found = self.db.execute(
            select(func.count())
            .select_from(GpsTrackSample)
            .where(
                GpsTrackSample.trip_id == trip_id,
                GpsTrackSample.id.in_(sample_ids),
            )
        ).scalar_one()
        if found != len(sample_ids):
            raise TrackSampleNotFoundError(
                'Every sample id must be a retained point in this trip'
            )
        if len(session_ids) > 1:
            raise TrackingValidationError('Edit only one recording at a time')
        for session in self.db.scalars(
            select(GpsTrackingSession).where(GpsTrackingSession.id.in_(session_ids))
        ):
            self._require_editable(session)
        return session_ids

    # ------------------------------------------------------------------
    # Timeline geometry
    # ------------------------------------------------------------------
    def build_timeline_geometry(
        self,
        *,
        trip_id: uuid.UUID,
        posts: list[Post],
        is_member: bool,
        share_live_location: bool,
        can_manage_tracking: bool = False,
    ) -> TimelineGeometry:
        """Build every GPS-derived route the post timeline exposes.

        Loads the trip's display track once — the points marked as retained when
        they were recorded, not its whole raw history — and slices it in Python
        rather than issuing a query per post interval. Which points that is, and
        which of them are semantic markers, were both decided on the write path.
        """
        gps_anchors = self._load_gps_anchors(trip_id)

        gps_anchors, flight_intervals, _ = self._flight_anchors(trip_id, gps_anchors)
        # Edge modes next to posts and segment edit ranges both look up the
        # nearest phone fix of one recording among the fixes loaded here.
        self._fixes_by_session = {}
        for anchor in gps_anchors:
            if anchor.source == 'MOBILE_GPS' and anchor.sample_id is not None:
                self._fixes_by_session.setdefault(anchor.session_id, []).append(anchor)
        self._fix_keys_by_session = {
            session_id: [fix.sort_key for fix in fixes]
            for session_id, fixes in self._fixes_by_session.items()
        }
        self._show_edit_ranges = can_manage_tracking
        open_session_ids = set(
            self.db.scalars(
                select(GpsTrackingSession.id).where(
                    GpsTrackingSession.trip_id == trip_id,
                    GpsTrackingSession.ended_at.is_(None),
                    GpsTrackingSession.deleted_at.is_(None),
                )
            )
        )
        # Existing helpers accept membership checks via a set of open session IDs.
        open_session_id = open_session_ids
        post_anchors = [self._post_anchor(post) for post in posts]
        post_anchors = [
            self._project_post(anchor, gps_anchors, flight_intervals)
            for anchor in post_anchors
        ]

        if not post_anchors:
            return self._postless_geometry(
                gps_anchors=gps_anchors,
                open_session_id=open_session_id,
                is_member=is_member,
                share_live_location=share_live_location,
            )

        opening_segments = self._build_opening_route(
            gps_anchors=gps_anchors,
            first_post=post_anchors[0],
        )
        transition_segments: dict[int, list[PostTimelineRouteSegmentResponse]] = {}
        for index in range(len(post_anchors) - 1):
            transition_segments[index] = self._build_transition(
                gps_anchors=gps_anchors,
                post_a=post_anchors[index],
                post_b=post_anchors[index + 1],
            )

        final_segments, final_route_has_open_endpoint = self._build_final_route(
            gps_anchors=gps_anchors,
            final_post=post_anchors[-1],
            open_session_id=open_session_id,
            is_member=is_member,
            share_live_location=share_live_location,
        )

        return TimelineGeometry(
            opening_segments=opening_segments,
            transition_segments=transition_segments,
            final_segments=final_segments,
            carries_unbounded_open_geometry=final_route_has_open_endpoint,
        )

    def _postless_geometry(
        self,
        *,
        gps_anchors: list[_Anchor],
        open_session_id: set[uuid.UUID],
        is_member: bool,
        share_live_location: bool,
    ) -> TimelineGeometry:
        """The whole retained path, because no post divides history from now.

        This is the one opening route with no upper bound, so its open-session
        tail is the only part of ``opening_route`` the live-sharing switch gates.
        """
        include_open = is_member or share_live_location
        anchors = [
            anchor
            for anchor in gps_anchors
            if include_open or anchor.session_id not in open_session_id
        ]
        segments = (
            self._segments_from_anchors(
                anchors,
                member_only_session_id=(
                    open_session_id if is_member and not share_live_location else None
                ),
            )
            if self._is_drawable_path(anchors)
            else None
        )
        opening_has_open_endpoint = segments is not None and any(
            anchor.session_id in open_session_id for anchor in anchors
        )
        return TimelineGeometry(
            opening_segments=segments,
            transition_segments={},
            final_segments=None,
            carries_unbounded_open_geometry=opening_has_open_endpoint,
        )

    def _is_drawable_path(self, anchors: list[_Anchor]) -> bool:
        """Whether an unbounded path has enough behind it to draw at all.

        Two points make a line. So does one, but only when compaction reduced a
        confirmed stop down to it: a single raw fix is a position rather than a
        route, and drawing it would claim more than one reading supports. The
        count only runs for a trip whose entire display track is that one point,
        so it never touches the ordinary path.
        """
        if len(anchors) >= 2:
            return True
        if not anchors:
            return False
        session_id = anchors[0].session_id
        return session_id is not None and self._count_samples(session_id) > 1

    def _build_opening_route(
        self,
        *,
        gps_anchors: list[_Anchor],
        first_post: _Anchor,
    ) -> list[PostTimelineRouteSegmentResponse] | None:
        """Every retained point before the first visible post, then that post.

        No live-sharing gate applies. Every coordinate here sorts before a post
        whose location and timestamp the same reader can already see, so the
        route cannot disclose a present position even when the points come from
        a session that is still open.
        """
        leading = [
            anchor for anchor in gps_anchors if anchor.sort_key < first_post.sort_key
        ]
        if not leading:
            return None
        return self._segments_from_anchors(
            [*leading, first_post],
        )

    def _build_transition(
        self,
        *,
        gps_anchors: list[_Anchor],
        post_a: _Anchor,
        post_b: _Anchor,
    ) -> list[PostTimelineRouteSegmentResponse]:
        between = [
            anchor
            for anchor in gps_anchors
            if post_a.sort_key < anchor.sort_key < post_b.sort_key
        ]
        # With no GPS point between them the two-item anchor list naturally
        # produces the existing straight UNKNOWN post-to-post segment.
        return self._segments_from_anchors(
            [post_a, *between, post_b],
        )

    def _build_final_route(
        self,
        *,
        gps_anchors: list[_Anchor],
        final_post: _Anchor,
        open_session_id: set[uuid.UUID],
        is_member: bool,
        share_live_location: bool,
    ) -> tuple[list[PostTimelineRouteSegmentResponse] | None, bool]:
        # Members always see the trip's trailing path. Other readers only see
        # it when live-location sharing is enabled.
        if not (is_member or share_live_location):
            return None, False

        trailing = [
            anchor for anchor in gps_anchors if anchor.sort_key > final_post.sort_key
        ]
        if not trailing:
            return None, False

        return (
            self._segments_from_anchors(
                [final_post, *trailing],
                visible_to_members_only=is_member and not share_live_location,
            ),
            bool(open_session_id) and trailing[-1].session_id in open_session_id,
        )

    # ------------------------------------------------------------------
    # Anchor plumbing
    # ------------------------------------------------------------------
    @staticmethod
    def _post_anchor(post: Post) -> _Anchor:
        # Posts sort before GPS points at equal timestamps, so the second key
        # element is the anchor kind.
        return _Anchor(
            sort_key=(post.occurred_at, 0, post.id),
            recorded_at=post.occurred_at,
            latitude=post.location.latitude,
            longitude=post.location.longitude,
            travel_mode=None,
            is_post=True,
        )

    def _load_gps_anchors(self, trip_id: uuid.UUID) -> list[_Anchor]:
        """Load the trip's display track, newest schema flags included.

        Only points marked ``is_display_retained`` are read. They are the ones
        simplification kept when the session was recorded, so this stays
        proportional to the drawn route rather than to how long the trip has
        been recording.
        """
        rows = self.db.execute(
            select(
                GpsTrackSample.recorded_at,
                GpsTrackSample.id,
                GpsTrackSample.latitude,
                GpsTrackSample.longitude,
                GpsTrackSample.accuracy_meters,
                GpsTrackSample.speed_mps,
                GpsTrackSample.travel_mode,
                GpsTrackSample.session_id,
                GpsTrackSample.is_post_candidate,
                GpsTrackingSession.started_at,
                GpsTrackingSession.source,
            )
            .join(
                GpsTrackingSession,
                GpsTrackingSession.id == GpsTrackSample.session_id,
            )
            .where(
                GpsTrackSample.trip_id == trip_id,
                GpsTrackSample.is_display_retained,
                GpsTrackingSession.deleted_at.is_(None),
            )
            .order_by(
                GpsTrackSample.recorded_at.asc(),
                GpsTrackingSession.started_at.asc(),
                GpsTrackSample.session_id.asc(),
                GpsTrackSample.id.asc(),
            )
        ).all()

        return [
            _Anchor(
                # Same-time GPS points order by their session's start, then
                # session id, then sample id, so touching sessions interleave
                # deterministically instead of by unrelated point UUIDs.
                sort_key=(
                    row.recorded_at,
                    1,
                    row.started_at,
                    row.session_id,
                    row.id,
                ),
                recorded_at=row.recorded_at,
                latitude=row.latitude,
                longitude=row.longitude,
                travel_mode=TravelMode(row.travel_mode),
                is_post=False,
                session_id=row.session_id,
                accuracy_meters=row.accuracy_meters,
                speed_mps=row.speed_mps,
                sample_id=row.id,
                # Long stays are stored as candidates too, so this one column
                # covers every marker simplification has to preserve.
                is_semantic_marker=row.is_post_candidate,
                source=row.source,
            )
            for row in rows
        ]

    def _segments_from_anchors(
        self,
        anchors: list[_Anchor],
        *,
        visible_to_members_only: bool = False,
        member_only_session_id: set[uuid.UUID] | None = None,
    ) -> list[PostTimelineRouteSegmentResponse]:
        """Turn a chronological anchor list into mode-split, simplified segments."""
        if len(anchors) == 1:
            # A session that never left one place compacts to a single stored
            # point. That is still somewhere the traveller was, so it is drawn
            # as a degenerate line rather than dropped.
            only = anchors[0]
            return [
                self._segment(
                    only.travel_mode or TravelMode.UNKNOWN,
                    [only],
                    visible_to_members_only=visible_to_members_only
                    or (
                        member_only_session_id is not None
                        and only.session_id in member_only_session_id
                    ),
                )
            ]

        segments: list[PostTimelineRouteSegmentResponse] = []
        current_mode = self._edge_mode(anchors[0], anchors[1])
        current_source = self._edge_source(anchors[0], anchors[1])
        current_member_only = visible_to_members_only or (
            member_only_session_id is not None
            and anchors[1].session_id in member_only_session_id
        )
        current: list[_Anchor] = [anchors[0], anchors[1]]

        for previous, current_anchor in zip(anchors[1:], anchors[2:], strict=False):
            mode = self._edge_mode(previous, current_anchor)
            member_only = visible_to_members_only or (
                member_only_session_id is not None
                and current_anchor.session_id in member_only_session_id
            )
            source = self._edge_source(previous, current_anchor)
            if (
                mode != current_mode
                or source != current_source
                or member_only != current_member_only
            ):
                segments.append(
                    self._with_edit(
                        self._segment(
                            current_mode,
                            current,
                            visible_to_members_only=current_member_only,
                        ),
                        current,
                    )
                )
                # The boundary coordinate belongs to both adjacent segments.
                current = [current[-1]]
                current_mode = mode
                current_source = source
                current_member_only = member_only
            current.append(current_anchor)

        segments.append(
            self._with_edit(
                self._segment(
                    current_mode,
                    current,
                    visible_to_members_only=current_member_only,
                ),
                current,
            )
        )
        return segments

    _fixes_by_session: dict[uuid.UUID | None, list[_Anchor]] = {}  # noqa: RUF012
    _fix_keys_by_session: dict[uuid.UUID | None, list[tuple]] = {}  # noqa: RUF012
    _show_edit_ranges: bool = False

    def _nearest_fix(
        self, post: _Anchor, session_id: uuid.UUID | None, *, before: bool
    ) -> _Anchor | None:
        """The recording's phone fix just before or just after a post."""
        fixes = self._fixes_by_session.get(session_id, [])
        keys = self._fix_keys_by_session.get(session_id, [])
        if before:
            position = bisect_left(keys, post.sort_key)
            return fixes[position - 1] if position > 0 else None
        position = bisect_right(keys, post.sort_key)
        return fixes[position] if position < len(fixes) else None

    def _with_edit(
        self,
        segment: PostTimelineRouteSegmentResponse,
        anchors: list[_Anchor],
    ) -> PostTimelineRouteSegmentResponse:
        """Add the fix range behind a phone-recorded segment, for MANAGE_TRACKING.

        The range runs from the last fix at or before the segment's start to the
        first fix at or after its end, both in the segment's own recording. A
        post at either end borrows the nearest fix of that recording beyond it.
        Without such a fix, the segment's own outermost fix bounds it; a segment
        with no range left, or one across recordings, has none.
        """
        if not self._show_edit_ranges or segment.source != 'MOBILE_GPS':
            return segment
        gps = [anchor for anchor in anchors if not anchor.is_post]
        sessions = {anchor.session_id for anchor in gps}
        if len(sessions) != 1 or any(anchor.source != 'MOBILE_GPS' for anchor in gps):
            return segment
        (session_id,) = sessions

        def nearest(post: _Anchor, *, before: bool) -> _Anchor | None:
            return self._nearest_fix(post, session_id, before=before)

        # Without a fix beyond a post, the segment's own outermost fix bounds
        # the range: the line between it and the post is not editable then.
        first = (
            anchors[0]
            if not anchors[0].is_post
            else nearest(anchors[0], before=True) or (gps[0] if gps else None)
        )
        last = (
            anchors[-1]
            if not anchors[-1].is_post
            else nearest(anchors[-1], before=False) or (gps[-1] if gps else None)
        )
        if first is None or last is None or first.sample_id == last.sample_id:
            return segment
        return segment.model_copy(
            update={
                'edit': PostTimelineRouteSegmentEdit(
                    session_id=session_id,
                    after_sample_id=first.sample_id,
                    to_sample_id=last.sample_id,
                )
            }
        )



    def _edge_mode(self, source: _Anchor, destination: _Anchor) -> TravelMode:
        if (
            destination.source in ('FLIGHT_ESTIMATE', 'FLIGHT_TRACK')
            and source.session_id != destination.session_id
        ):
            # The straight jump into a flight is not the flight: only the
            # flight's own line gets its plane badge.
            return TravelMode.UNKNOWN
        if not destination.is_post:
            return destination.travel_mode or TravelMode.UNKNOWN
        if source.is_post:
            return TravelMode.UNKNOWN
        if source.source != 'MOBILE_GPS':
            # A flight carries its own mode up to a post on its arc.
            return source.travel_mode or TravelMode.UNKNOWN
        # A post carries no mode of its own. Both lines next to it take the
        # mode of the next fix of the same recording, so a post inside a gap
        # (a photo at the arrival airport) doesn't give the flight line the
        # walk's badge: after a gap that fix ends an unresolved hop.
        following = self._nearest_fix(destination, source.session_id, before=False)
        if following is not None:
            return following.travel_mode or TravelMode.UNKNOWN
        # The last post of a recording: the previous fix's mode, if the post
        # is close enough in time for that to still describe the approach.
        if (destination.recorded_at - source.recorded_at).total_seconds() <= MAX_HOP_S:
            return source.travel_mode or TravelMode.UNKNOWN
        return TravelMode.UNKNOWN

    @classmethod
    def _segment(
        cls,
        travel_mode: TravelMode,
        anchors: list[_Anchor],
        *,
        visible_to_members_only: bool = False,
    ) -> PostTimelineRouteSegmentResponse:
        """Draw one mode-consistent stretch of route.

        Stationary compaction already ran when these points were recorded, so
        all that is left is to simplify the stretch between whichever anchors
        bound it. Post anchors split a stretch that the stored track did not,
        which only ever adds detail back.
        """
        coordinates = [(anchor.longitude, anchor.latitude) for anchor in anchors]
        if len(coordinates) == 1:
            return cls._line_segment(
                travel_mode,
                coordinates * 2,
                source=anchors[0].source,
                visible_to_members_only=visible_to_members_only,
            )

        if anchors[0].source == 'FLIGHT_TRACK' and all(a.session_id == anchors[0].session_id for a in anchors):
            return cls._line_segment(travel_mode, coordinates, source='FLIGHT_TRACK', visible_to_members_only=visible_to_members_only)
        required_indices = {
            index for index, anchor in enumerate(anchors) if anchor.is_semantic_marker
        }
        simplified = [
            coordinates[index]
            for index in simplify_line_indices(
                coordinates,
                required_indices=required_indices,
            )
        ]
        return cls._line_segment(
            travel_mode,
            simplified if len(simplified) > 1 else simplified * 2,
            source=cls._edge_source(anchors[0], anchors[1]),
            visible_to_members_only=visible_to_members_only,
        )

    @staticmethod
    def _line_segment(
        travel_mode: TravelMode,
        coordinates: list[tuple[float, float]],
        *,
        visible_to_members_only: bool,
        source: str = 'POST_CONNECTOR',
    ) -> PostTimelineRouteSegmentResponse:
        return PostTimelineRouteSegmentResponse(
            travel_mode=travel_mode,
            geometry=GeoJsonLineString(coordinates=coordinates),
            source=source,
            visible_to_members_only=visible_to_members_only,
        )

    # ------------------------------------------------------------------
    # Shared helpers
    # ------------------------------------------------------------------
    def _require_trip(self, trip_id: uuid.UUID) -> Trip:
        trip = self.db.get(Trip, trip_id)
        if trip is None:
            raise TripNotFoundError(f'Trip not found: {trip_id}')
        return trip

    def _lock_trip(self, trip_id: uuid.UUID) -> None:
        lock_trip(self.db, trip_id)

    def _require_membership(
        self,
        *,
        trip_id: uuid.UUID,
        user_id: uuid.UUID,
    ) -> TripMember:
        membership = get_membership(self.db, trip_id=trip_id, user_id=user_id)
        if membership is None:
            # Conceal the trip from a caller who cannot read it at all; a trip
            # reader who merely lacks the permission gets a 403.
            if (
                get_trip_read_access(
                    self.db,
                    trip_id=trip_id,
                    current_user_id=user_id,
                )
                is None
            ):
                raise TripNotFoundError(f'Trip not found: {trip_id}')
            raise TrackingPermissionError('The user does not have enough privileges')
        return membership

    def _require_trip_permission(
        self,
        *,
        trip_id: uuid.UUID,
        user_id: uuid.UUID,
        permission: TripPermission,
    ) -> TripMember:
        membership = self._require_membership(trip_id=trip_id, user_id=user_id)
        if not role_has_permission(membership.role, permission):
            raise TrackingPermissionError('The user does not have enough privileges')
        return membership

    def _get_open_session(self, trip_id: uuid.UUID) -> GpsTrackingSession | None:
        return self.db.execute(
            select(GpsTrackingSession).where(
                GpsTrackingSession.trip_id == trip_id,
                GpsTrackingSession.source == 'MOBILE_GPS',
                GpsTrackingSession.ended_at.is_(None),
                GpsTrackingSession.deleted_at.is_(None),
            )
        ).scalar_one_or_none()

    def _get_session(
        self,
        *,
        trip_id: uuid.UUID,
        session_id: uuid.UUID,
    ) -> GpsTrackingSession:
        session = self.db.execute(
            select(GpsTrackingSession)
            .where(
                GpsTrackingSession.id == session_id,
                GpsTrackingSession.trip_id == trip_id,
                GpsTrackingSession.deleted_at.is_(None),
            )
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if session is None:
            raise TrackingSessionNotFoundError(f'Session not found: {session_id}')
        return session

    def _require_no_overlap(
        self,
        *,
        trip_id: uuid.UUID,
        session_id: uuid.UUID,
        started_at: datetime,
        ended_at: datetime | None,
        source: str = 'MOBILE_GPS',
    ) -> None:
        """Reject a session interval that collides with an accepted one.

        Intervals are half-open ``[started_at, ended_at)`` so two sessions may
        touch at a single timestamp, and an open session occupies
        ``[started_at, infinity)``.
        """
        others = self.db.execute(
            select(GpsTrackingSession).where(
                GpsTrackingSession.trip_id == trip_id,
                GpsTrackingSession.id != session_id,
                GpsTrackingSession.source.in_(('FLIGHT_ESTIMATE', 'FLIGHT_TRACK')) if source in ('FLIGHT_ESTIMATE', 'FLIGHT_TRACK') else GpsTrackingSession.source == source,
                GpsTrackingSession.deleted_at.is_(None),
            )
        ).scalars()

        for other in others:
            starts_before_other_ends = (
                other.ended_at is None or started_at < other.ended_at
            )
            other_starts_before_this_ends = (
                ended_at is None or other.started_at < ended_at
            )
            if starts_before_other_ends and other_starts_before_this_ends:
                raise TrackingSessionConflictError(
                    f'Session overlaps an accepted session: {other.id}'
                )

    @staticmethod
    def _require_mobile(session):
        if session.source in ('FLIGHT_ESTIMATE', 'FLIGHT_TRACK'):
            raise TrackingPermissionError(
                'Flight recordings are managed by the server.'
            )

    def _require_editable(self, session):
        if session.source in ('FLIGHT_ESTIMATE', 'FLIGHT_TRACK') and session.ended_at is None:
            raise FlightRecordingActiveError(
                'Complete or stop this flight recording before editing its points.'
            )
        if session.source in ('FLIGHT_ESTIMATE', 'FLIGHT_TRACK'):
            from services.gps.flight_tracking_service import FlightTrackingService
            FlightTrackingService(self.db).cancel_final(session)

    @staticmethod
    def _edge_source(a, b):
        if a.source == b.source and a.source in ('FLIGHT_ESTIMATE', 'FLIGHT_TRACK') and a.session_id == b.session_id:
            return a.source
        if a.is_post and b.is_post:
            return 'POST_CONNECTOR'
        return 'MOBILE_GPS'

    def _flight_anchors(self, trip_id, anchors):
        from services.gps.flight_tracking_service import (
            FlightTrackingService,
            airport_coordinates,
        )
        from services.gps.flight_geometry import arc, estimate

        intervals = []
        occluded_intervals = []
        open_id = None
        for flight in FlightTrackingService(self.db).flights(trip_id):
            session = flight.session
            if session is None or session.deleted_at or flight.stop_reason:
                continue
            e = estimate(flight, utcnow())
            if session.ended_at is None:
                occluded_intervals.append((session.started_at, utcnow()))
                if session.source == 'FLIGHT_TRACK':
                    open_id = session.id
                    intervals.append((session.started_at, utcnow(), session.id))
                    continue
                if e is None:
                    continue
                open_id = session.id
                end = e.position_at
                coordinates = arc(
                    airport_coordinates(flight.departure_airport),
                    airport_coordinates(flight.arrival_airport),
                    finish=e.progress,
                )
                points = [
                    _Anchor(
                        sort_key=(
                            session.started_at + (end - session.started_at) * i / 64,
                            1,
                            session.started_at,
                            session.id,
                            i,
                        ),
                        recorded_at=session.started_at
                        + (end - session.started_at) * i / 64,
                        longitude=c[0],
                        latitude=c[1],
                        travel_mode=TravelMode.FLIGHT,
                        is_post=False,
                        session_id=session.id,
                        source='FLIGHT_ESTIMATE',
                    )
                    for i, c in enumerate(coordinates)
                ]
                anchors = [a for a in anchors if a.session_id != session.id]
                anchors.extend(points)
            elif flight.completion_source:
                end = session.ended_at
                occluded_intervals.append((session.started_at, end))
            else:
                continue
            intervals.append(
                (
                    session.started_at,
                    utcnow() if session.ended_at is None else end,
                    session.id,
                )
            )
        anchors = [
            a
            for a in anchors
            if a.source in ('FLIGHT_ESTIMATE', 'FLIGHT_TRACK')
            or not any(
                start <= a.recorded_at <= end for start, end in occluded_intervals
            )
        ]
        return sorted(anchors, key=lambda a: a.sort_key), intervals, open_id

    @staticmethod
    def _project_post(anchor, gps_anchors, intervals):
        for start, end, session_id in intervals:
            if start <= anchor.recorded_at <= end:
                points = [a for a in gps_anchors if a.session_id == session_id]
                before = next(
                    (
                        a
                        for a in reversed(points)
                        if a.recorded_at <= anchor.recorded_at
                    ),
                    points[0] if points else None,
                )
                after = next(
                    (a for a in points if a.recorded_at >= anchor.recorded_at),
                    points[-1] if points else None,
                )
                if before and after:
                    from services.gps.flight_geometry import arc_point

                    fraction = (
                        (anchor.recorded_at - before.recorded_at)
                        / (after.recorded_at - before.recorded_at)
                        if after.recorded_at > before.recorded_at
                        else 0
                    )
                    lon, lat = arc_point(
                        (before.longitude, before.latitude),
                        (after.longitude, after.latitude),
                        fraction,
                    )
                    return replace(
                        anchor,
                        latitude=lat,
                        longitude=lon,
                        source=before.source,
                        session_id=session_id,
                        travel_mode=TravelMode.FLIGHT,
                    )
        return anchor
