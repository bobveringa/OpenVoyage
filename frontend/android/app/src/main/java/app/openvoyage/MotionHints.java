package app.openvoyage;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;

import androidx.core.content.ContextCompat;

import com.google.android.gms.location.ActivityRecognition;
import com.google.android.gms.location.ActivityTransition;
import com.google.android.gms.location.ActivityTransitionEvent;
import com.google.android.gms.location.ActivityTransitionRequest;
import com.google.android.gms.location.DetectedActivity;

import java.util.ArrayList;
import java.util.List;

/**
 * Activity recognition hints for transport mode detection, on phones with
 * Play Services and the permission. Owned by {@link TrackingService} while it
 * records, in the tracker process.
 *
 * <p>Hints never request a fix or change how the recording runs. When they
 * are off, unavailable or quiet (microG delivers no events), samples simply
 * carry no activity.
 */
final class MotionHints {

    private static final String TAG = "OVMotionHints";
    private static final String PREFS = "openvoyage-motion-hints";
    private static final String PREF_ACTIVE = "active";
    private static final String PREF_TIMELINE = "timeline";
    private static final String PREF_BOOT = "boot";
    private static final int REQUEST_CODE = 4107;

    private static final int[] ACTIVITY_TYPES = {
            DetectedActivity.STILL,
            DetectedActivity.WALKING,
            DetectedActivity.RUNNING,
            DetectedActivity.ON_BICYCLE,
            DetectedActivity.IN_VEHICLE,
    };

    private MotionHints() {
    }

    /** Whether this phone can deliver hints: Play Services and the permission. */
    static boolean isAvailable(Context context) {
        return FusedLocationEngine.isAvailable(context) && hasPermission(context);
    }

    static boolean hasPermission(Context context) {
        // Below Android 10 the Play Services permission is granted at install.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return true;
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACTIVITY_RECOGNITION)
                == PackageManager.PERMISSION_GRANTED;
    }

    /** Starts listening for transitions. Safe to repeat. */
    @SuppressLint("MissingPermission")
    static void start(Context context) {
        if (!isAvailable(context)) {
            setActive(context, false);
            return;
        }
        List<ActivityTransition> transitions = new ArrayList<>();
        for (int type : ACTIVITY_TYPES) {
            for (int transition : new int[] {
                    ActivityTransition.ACTIVITY_TRANSITION_ENTER,
                    ActivityTransition.ACTIVITY_TRANSITION_EXIT}) {
                transitions.add(new ActivityTransition.Builder()
                        .setActivityType(type)
                        .setActivityTransition(transition)
                        .build());
            }
        }
        try {
            ActivityRecognition.getClient(context)
                    .requestActivityTransitionUpdates(
                            new ActivityTransitionRequest(transitions), pendingIntent(context))
                    .addOnSuccessListener(ignored -> setActive(context, true))
                    .addOnFailureListener(error -> {
                        Log.w(TAG, "Activity transitions unavailable", error);
                        setActive(context, false);
                    });
        } catch (RuntimeException error) {
            Log.w(TAG, "Activity transitions unavailable", error);
            setActive(context, false);
        }
    }

    /** Stops listening. The timeline is kept, so a restart can continue it. */
    @SuppressLint("MissingPermission")
    static void stop(Context context) {
        setActive(context, false);
        if (!FusedLocationEngine.isAvailable(context) || !hasPermission(context)) return;
        try {
            ActivityRecognition.getClient(context)
                    .removeActivityTransitionUpdates(pendingIntent(context));
        } catch (RuntimeException error) {
            Log.w(TAG, "Could not remove activity transitions", error);
        }
    }

    /** Forgets all history: at the start and end of a recording. */
    static void reset(Context context) {
        prefs(context).edit().remove(PREF_TIMELINE).remove(PREF_BOOT).apply();
    }

    /** Records transition events delivered to {@link TrackingActivityReceiver}. */
    static synchronized void record(Context context, List<ActivityTransitionEvent> events) {
        ActivityTimeline timeline = load(context);
        for (ActivityTransitionEvent event : events) {
            String activity = activity(event.getActivityType());
            if (activity == null) continue;
            timeline.add(event.getElapsedRealTimeNanos() / 1_000_000L, activity,
                    event.getTransitionType() == ActivityTransition.ACTIVITY_TRANSITION_ENTER);
        }
        save(context, timeline);
    }

    /**
     * The hint for the hop between two fixes, or null. Null whenever hints are
     * off, so a phone without them uploads exactly what it did before.
     */
    static synchronized String choose(Context context, long fromElapsedMs, long toElapsedMs) {
        if (!prefs(context).getBoolean(PREF_ACTIVE, false)) return null;
        ActivityTimeline timeline = load(context);
        if (timeline.isEmpty()) return null;
        String hint = timeline.choose(fromElapsedMs, toElapsedMs);
        timeline.prune(toElapsedMs - ActivityTimeline.LATE_EVENT_MS);
        save(context, timeline);
        return hint;
    }

    static String activity(int type) {
        switch (type) {
            case DetectedActivity.STILL: return ActivityTimeline.STILL;
            case DetectedActivity.WALKING:
            case DetectedActivity.RUNNING:
            case DetectedActivity.ON_FOOT: return ActivityTimeline.FOOT;
            case DetectedActivity.ON_BICYCLE: return ActivityTimeline.BIKE;
            case DetectedActivity.IN_VEHICLE: return ActivityTimeline.VEHICLE;
            default: return null;
        }
    }

    private static ActivityTimeline load(Context context) {
        SharedPreferences prefs = prefs(context);
        // Elapsed realtime restarts at boot, so older history is meaningless.
        if (prefs.getInt(PREF_BOOT, -1) != TrackingStore.get(context).boot()) {
            return new ActivityTimeline();
        }
        return ActivityTimeline.parse(prefs.getString(PREF_TIMELINE, ""));
    }

    private static void save(Context context, ActivityTimeline timeline) {
        prefs(context).edit()
                .putString(PREF_TIMELINE, timeline.serialize())
                .putInt(PREF_BOOT, TrackingStore.get(context).boot())
                .apply();
    }

    private static void setActive(Context context, boolean active) {
        prefs(context).edit().putBoolean(PREF_ACTIVE, active).apply();
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static PendingIntent pendingIntent(Context context) {
        Intent intent = new Intent(context, TrackingActivityReceiver.class);
        // Play Services adds the result as extras, so the intent must be mutable.
        int flags = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
        return PendingIntent.getBroadcast(context, REQUEST_CODE, intent, flags);
    }
}
