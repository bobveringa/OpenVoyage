package app.openvoyage;

import java.util.ArrayList;
import java.util.List;

/**
 * Activity recognition transitions over time, and the activity hint for the
 * hop between two fixes. Pure Java so it can be unit-tested off device.
 *
 * <p>Times are elapsed-realtime milliseconds, the clock fixes and transition
 * events share. Transition events arrive late, so they are kept sorted by
 * their own time rather than by arrival.
 */
final class ActivityTimeline {

    static final String STILL = "STILL";
    static final String FOOT = "FOOT";
    static final String BIKE = "BIKE";
    static final String VEHICLE = "VEHICLE";

    /** A moving activity needs this share of the hop's moving time. */
    static final double DOMINANT_SHARE = 0.8;
    /** With less known time than this share of the hop, no hint is given. */
    static final double KNOWN_SHARE = 0.5;
    /** Events may arrive this late; history this close to a fix is kept. */
    static final long LATE_EVENT_MS = 10 * 60_000L;

    private static final class Event {
        final long atMs;
        final String activity;
        final boolean enter;

        Event(long atMs, String activity, boolean enter) {
            this.atMs = atMs;
            this.activity = activity;
            this.enter = enter;
        }
    }

    private final List<Event> events = new ArrayList<>();

    /** Records one transition. Unknown activities are ignored. */
    void add(long atMs, String activity, boolean enter) {
        if (!STILL.equals(activity) && !FOOT.equals(activity)
                && !BIKE.equals(activity) && !VEHICLE.equals(activity)) {
            return;
        }
        int index = events.size();
        while (index > 0 && events.get(index - 1).atMs > atMs) index--;
        events.add(index, new Event(atMs, activity, enter));
    }

    boolean isEmpty() {
        return events.isEmpty();
    }

    /** The activity at {@code atMs}, or null when unknown. */
    String stateAt(long atMs) {
        String state = null;
        for (Event event : events) {
            if (event.atMs > atMs) break;
            state = apply(state, event);
        }
        return state;
    }

    private static String apply(String state, Event event) {
        if (event.enter) return event.activity;
        return event.activity.equals(state) ? null : state;
    }

    /**
     * The hint for the hop from {@code fromMs} to {@code toMs}: STILL when the
     * phone was still the whole time, otherwise the moving activity covering
     * at least 80% of the moving time (still time is ignored), otherwise null.
     */
    String choose(long fromMs, long toMs) {
        long window = toMs - fromMs;
        if (window <= 0) return null;
        long still = 0, foot = 0, bike = 0, vehicle = 0;
        String state = stateAt(fromMs);
        long cursor = fromMs;
        for (Event event : events) {
            if (event.atMs <= fromMs) continue;
            if (event.atMs >= toMs) break;
            long span = event.atMs - cursor;
            if (STILL.equals(state)) still += span;
            else if (FOOT.equals(state)) foot += span;
            else if (BIKE.equals(state)) bike += span;
            else if (VEHICLE.equals(state)) vehicle += span;
            state = apply(state, event);
            cursor = event.atMs;
        }
        long span = toMs - cursor;
        if (STILL.equals(state)) still += span;
        else if (FOOT.equals(state)) foot += span;
        else if (BIKE.equals(state)) bike += span;
        else if (VEHICLE.equals(state)) vehicle += span;

        long moving = foot + bike + vehicle;
        if (still == window) return STILL;
        if (moving == 0 || still + moving < window * KNOWN_SHARE) return null;
        if (foot >= moving * DOMINANT_SHARE) return FOOT;
        if (bike >= moving * DOMINANT_SHARE) return BIKE;
        if (vehicle >= moving * DOMINANT_SHARE) return VEHICLE;
        return null;
    }

    /** Drops history before {@code beforeMs}, keeping the state it leaves. */
    void prune(long beforeMs) {
        String state = stateAt(beforeMs);
        events.removeIf(event -> event.atMs <= beforeMs);
        if (state != null) events.add(0, new Event(beforeMs, state, true));
    }

    /** A compact form for SharedPreferences: {@code atMs,activity,enter;...}. */
    String serialize() {
        StringBuilder out = new StringBuilder();
        for (Event event : events) {
            if (out.length() > 0) out.append(';');
            out.append(event.atMs).append(',').append(event.activity).append(',')
                    .append(event.enter ? '1' : '0');
        }
        return out.toString();
    }

    static ActivityTimeline parse(String value) {
        ActivityTimeline timeline = new ActivityTimeline();
        if (value == null || value.isEmpty()) return timeline;
        for (String item : value.split(";")) {
            String[] parts = item.split(",");
            if (parts.length != 3) continue;
            try {
                timeline.add(Long.parseLong(parts[0]), parts[1], "1".equals(parts[2]));
            } catch (NumberFormatException ignored) {
                // A damaged entry only costs a hint.
            }
        }
        return timeline;
    }
}
