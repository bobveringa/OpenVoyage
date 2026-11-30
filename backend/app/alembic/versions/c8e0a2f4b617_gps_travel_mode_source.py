"""Who set a GPS sample's transport mode, and the phone's activity hint.

- Adds ``gps_track_samples.travel_mode_source`` (``AUTO`` or ``USER``). A
  constant server default, so Postgres does not rewrite the table.
- Adds ``gps_track_samples.activity``: an optional, write-only hint from the
  phone's activity recognition (``STILL``, ``FOOT``, ``BIKE`` or ``VEHICLE``).
- Marks every existing phone-recorded sample with a mode as ``USER``: until now
  only people set modes. Flight sessions stay ``AUTO``; detection skips them.
"""

from alembic import op
import sqlalchemy as sa

revision = 'c8e0a2f4b617'
down_revision = 'a7c9e1f3b524'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        'gps_track_samples',
        sa.Column(
            'travel_mode_source',
            sa.String(8),
            nullable=False,
            server_default='AUTO',
        ),
    )
    op.add_column('gps_track_samples', sa.Column('activity', sa.String(8), nullable=True))
    op.create_check_constraint(
        'ck_gps_track_samples_travel_mode_source',
        'gps_track_samples',
        "travel_mode_source IN ('AUTO', 'USER')",
    )
    op.create_check_constraint(
        'ck_gps_track_samples_activity',
        'gps_track_samples',
        "activity IN ('STILL', 'FOOT', 'BIKE', 'VEHICLE')",
    )
    op.execute(
        """
        UPDATE gps_track_samples s
        SET travel_mode_source = 'USER'
        FROM gps_tracking_sessions t
        WHERE s.session_id = t.id
          AND t.source = 'MOBILE_GPS'
          AND s.travel_mode <> 'UNKNOWN'
        """
    )


def downgrade() -> None:
    op.drop_constraint(
        'ck_gps_track_samples_activity', 'gps_track_samples', type_='check'
    )
    op.drop_constraint(
        'ck_gps_track_samples_travel_mode_source', 'gps_track_samples', type_='check'
    )
    op.drop_column('gps_track_samples', 'activity')
    op.drop_column('gps_track_samples', 'travel_mode_source')
