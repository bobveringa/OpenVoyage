import uuid
from datetime import datetime
from typing import Literal, Self
from pydantic import BaseModel, Field, field_validator, model_validator

from models.database.gps_tracking import GpsTrackSample
from models.database.travel import TravelMode

MAX_SAMPLES_PER_BATCH = 1_000
MAX_SAMPLE_IDS_PER_REQUEST = 5_000
DEFAULT_RAW_SAMPLE_LIMIT = 2_000
MAX_RAW_SAMPLE_LIMIT = 5_000
MAX_POST_CANDIDATES = 180


def _reject_duplicates(sample_ids: list[uuid.UUID]) -> list[uuid.UUID]:
    if len(set(sample_ids)) != len(sample_ids):
        raise ValueError('sample_ids must be unique')
    return sample_ids


# ---------------------------------------------------------------------------
# Sessions
# ---------------------------------------------------------------------------
class TrackingSessionCreateRequest(BaseModel):
    started_at: datetime
    ended_at: datetime | None = None


class TrackingSessionEndRequest(BaseModel):
    ended_at: datetime


class TrackingSessionResponse(BaseModel):
    id: uuid.UUID
    started_at: datetime
    ended_at: datetime | None
    recorded_by_user_id: uuid.UUID | None
    sample_count: int
    source: Literal['MOBILE_GPS', 'FLIGHT_ESTIMATE', 'FLIGHT_TRACK'] = 'MOBILE_GPS'


class TrackingSessionListResponse(BaseModel):
    sessions: list[TrackingSessionResponse]


class TrackingUploadTokenResponse(BaseModel):
    upload_token: str
    token_type: str = 'bearer'
    trip_id: uuid.UUID
    session_id: uuid.UUID
    recorded_by_user_id: uuid.UUID
    expires_at: datetime


class TrackingUploadStateResponse(BaseModel):
    exists: bool
    deleted: bool
    recorded_by_user_id: uuid.UUID | None
    started_at: datetime | None
    ended_at: datetime | None
    server_time: datetime


class TrackingDeletedDetail(BaseModel):
    code: Literal['session_deleted'] = 'session_deleted'
    message: str = 'This recording was deleted.'


class TrackingConflictResponse(BaseModel):
    detail: TrackingDeletedDetail | str


# ---------------------------------------------------------------------------
# Samples
# ---------------------------------------------------------------------------
class TrackSampleRequest(BaseModel):
    id: uuid.UUID
    recorded_at: datetime
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    accuracy_meters: float | None = Field(default=None, ge=0)
    speed_mps: float | None = Field(default=None, ge=0)
    heading_degrees: float | None = Field(default=None, ge=0, le=360)
    altitude_meters: float | None = None
    # Modes are detected on the server or set with the range endpoint; an
    # upload never carries one. Write-only: never part of any response,
    # export or log.
    activity: Literal['STILL', 'FOOT', 'BIKE', 'VEHICLE'] | None = None

    @field_validator('altitude_meters')
    @classmethod
    def round_altitude(cls, altitude_meters: float | None) -> float | None:
        if altitude_meters is None:
            return None
        return round(altitude_meters, 2)


class TrackSampleBatchRequest(BaseModel):
    samples: list[TrackSampleRequest] = Field(
        min_length=1,
        max_length=MAX_SAMPLES_PER_BATCH,
    )

    @field_validator('samples')
    @classmethod
    def validate_unique_ids(
        cls,
        samples: list[TrackSampleRequest],
    ) -> list[TrackSampleRequest]:
        ids = [sample.id for sample in samples]
        if len(set(ids)) != len(ids):
            raise ValueError('sample ids must be unique within a batch')
        return samples


class TrackSampleBatchResponse(BaseModel):
    """The four buckets add up to the request length.

    That lets a client retire a whole queue slice and still reconcile its local
    point count against the server's.
    """

    accepted_samples: int
    filtered_samples: int
    duplicate_samples: int
    discarded_samples: int
    session_ended_at: datetime | None = None


class TrackSampleResponse(BaseModel):
    id: uuid.UUID
    recorded_at: datetime
    latitude: float
    longitude: float
    accuracy_meters: float | None
    speed_mps: float | None
    heading_degrees: float | None
    altitude_meters: float | None
    travel_mode: TravelMode
    travel_mode_source: Literal['AUTO', 'USER']

    @classmethod
    def from_model(cls, sample: GpsTrackSample) -> Self:
        return cls(
            id=sample.id,
            recorded_at=sample.recorded_at,
            latitude=sample.latitude,
            longitude=sample.longitude,
            accuracy_meters=sample.accuracy_meters,
            speed_mps=sample.speed_mps,
            heading_degrees=sample.heading_degrees,
            altitude_meters=sample.altitude_meters,
            travel_mode=TravelMode(sample.travel_mode),
            travel_mode_source=sample.travel_mode_source,
        )


class GpsPostCandidateResponse(BaseModel):
    """A deliberately sparse GPS point that can seed a new trip post.

    This is distinct from the raw-sample response: it contains only the
    fields needed by the map, is bounded server-side, and is never exposed to
    viewers or share-link readers.
    """

    id: uuid.UUID
    recorded_at: datetime
    latitude: float
    longitude: float

    @classmethod
    def from_model(cls, sample: GpsTrackSample) -> Self:
        return cls(
            id=sample.id,
            recorded_at=sample.recorded_at,
            latitude=sample.latitude,
            longitude=sample.longitude,
        )


# ---------------------------------------------------------------------------
# Bulk sample operations
# ---------------------------------------------------------------------------
class TrackSessionModeRequest(BaseModel):
    """A mode for one session's samples, from a start sample to ``to_sample_id``.

    The range starts at ``from_sample_id`` or right after ``after_sample_id``;
    exactly one is required. ``travel_mode`` null hands the range back to
    automatic detection.
    """

    from_sample_id: uuid.UUID | None = None
    after_sample_id: uuid.UUID | None = None
    to_sample_id: uuid.UUID
    travel_mode: TravelMode | None

    @model_validator(mode='after')
    def require_one_start(self) -> Self:
        if (self.from_sample_id is None) == (self.after_sample_id is None):
            raise ValueError('Give exactly one of from_sample_id and after_sample_id')
        return self


class TrackSampleModeChange(BaseModel):
    id: uuid.UUID
    travel_mode: TravelMode
    travel_mode_source: Literal['AUTO', 'USER']


class TrackSessionModeResponse(BaseModel):
    # Every sample of the session whose mode or source differs from before this
    # request: the requested range plus any AUTO neighbours detection changed.
    changed: list[TrackSampleModeChange]


class TrackingFlightSessionDetail(BaseModel):
    code: Literal['flight_session'] = 'flight_session'
    message: str


class TrackSampleDeleteRequest(BaseModel):
    sample_ids: list[uuid.UUID] = Field(
        min_length=1,
        max_length=MAX_SAMPLE_IDS_PER_REQUEST,
    )

    @field_validator('sample_ids')
    @classmethod
    def validate_unique(cls, sample_ids: list[uuid.UUID]) -> list[uuid.UUID]:
        return _reject_duplicates(sample_ids)


class TrackSampleDeleteResponse(BaseModel):
    deleted_count: int


class TrackSessionPointReplacement(BaseModel):
    id: uuid.UUID | None = None
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)


class TrackSessionPointsReplaceRequest(BaseModel):
    points: list[TrackSessionPointReplacement] = Field(max_length=6000)

    @field_validator('points')
    @classmethod
    def validate_unique_ids(
        cls,
        points: list[TrackSessionPointReplacement],
    ) -> list[TrackSessionPointReplacement]:
        ids = [point.id for point in points if point.id is not None]
        if len(set(ids)) != len(ids):
            raise ValueError('point ids must be unique')
        return points
