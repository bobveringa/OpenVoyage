package app.openvoyage;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class ActivityTimelineTest {
    private static final long MIN = 60_000L;

    @Test
    public void stillTheWholeHopIsStill() {
        ActivityTimeline timeline = new ActivityTimeline();
        timeline.add(0, ActivityTimeline.STILL, true);
        assertEquals(ActivityTimeline.STILL, timeline.choose(MIN, 11 * MIN));
    }

    @Test
    public void stillTimeIsIgnoredWhenPickingTheMovingActivity() {
        // 8 min parked, then 2 min driving: the hop is a drive.
        ActivityTimeline timeline = new ActivityTimeline();
        timeline.add(0, ActivityTimeline.STILL, true);
        timeline.add(8 * MIN, ActivityTimeline.STILL, false);
        timeline.add(8 * MIN, ActivityTimeline.VEHICLE, true);
        assertEquals(ActivityTimeline.VEHICLE, timeline.choose(0, 10 * MIN));
    }

    @Test
    public void mixedMovementGivesNoHint() {
        ActivityTimeline timeline = new ActivityTimeline();
        timeline.add(0, ActivityTimeline.FOOT, true);
        timeline.add(5 * MIN, ActivityTimeline.VEHICLE, true);
        assertNull(timeline.choose(0, 10 * MIN));
    }

    @Test
    public void aDominantActivityWins() {
        ActivityTimeline timeline = new ActivityTimeline();
        timeline.add(0, ActivityTimeline.FOOT, true);
        timeline.add(MIN, ActivityTimeline.BIKE, true);
        // 1 min walking, 9 min riding: 90% of the moving time.
        assertEquals(ActivityTimeline.BIKE, timeline.choose(0, 10 * MIN));
    }

    @Test
    public void mostlyUnknownTimeGivesNoHint() {
        ActivityTimeline timeline = new ActivityTimeline();
        timeline.add(7 * MIN, ActivityTimeline.VEHICLE, true);
        assertNull(timeline.choose(0, 10 * MIN));
        // An exit leaves the activity unknown again.
        timeline.add(8 * MIN, ActivityTimeline.VEHICLE, false);
        assertNull(timeline.choose(8 * MIN, 12 * MIN));
    }

    @Test
    public void noEventsGiveNoHint() {
        assertNull(new ActivityTimeline().choose(0, 10 * MIN));
    }

    @Test
    public void lateEventsAreOrderedByTheirOwnTime() {
        ActivityTimeline timeline = new ActivityTimeline();
        timeline.add(0, ActivityTimeline.STILL, true);
        // The vehicle event arrives after a later still event was recorded.
        timeline.add(20 * MIN, ActivityTimeline.STILL, true);
        timeline.add(2 * MIN, ActivityTimeline.VEHICLE, true);
        assertEquals(ActivityTimeline.VEHICLE, timeline.choose(0, 10 * MIN));
        assertEquals(ActivityTimeline.STILL, timeline.choose(20 * MIN, 25 * MIN));
    }

    @Test
    public void pruningKeepsTheCurrentState() {
        ActivityTimeline timeline = new ActivityTimeline();
        timeline.add(0, ActivityTimeline.FOOT, true);
        timeline.add(5 * MIN, ActivityTimeline.BIKE, true);
        timeline.prune(30 * MIN);
        assertEquals(ActivityTimeline.BIKE, timeline.stateAt(31 * MIN));
        assertEquals(ActivityTimeline.BIKE, timeline.choose(30 * MIN, 40 * MIN));
    }

    @Test
    public void stateIsRestoredAfterAServiceRestart() {
        ActivityTimeline timeline = new ActivityTimeline();
        timeline.add(0, ActivityTimeline.STILL, true);
        timeline.add(8 * MIN, ActivityTimeline.VEHICLE, true);
        timeline.add(9 * MIN, ActivityTimeline.VEHICLE, false);
        ActivityTimeline restored = ActivityTimeline.parse(timeline.serialize());
        assertEquals(timeline.serialize(), restored.serialize());
        assertEquals(timeline.choose(0, 9 * MIN), restored.choose(0, 9 * MIN));
        assertEquals(ActivityTimeline.VEHICLE, restored.choose(0, 9 * MIN));
    }

    @Test
    public void unknownActivitiesAndDamagedEntriesAreIgnored() {
        ActivityTimeline timeline = ActivityTimeline.parse("x,STILL,1;5,TILTING,1;7,FOOT,1");
        assertEquals(ActivityTimeline.FOOT, timeline.stateAt(8));
        assertEquals("7,FOOT,1", timeline.serialize());
    }
}
