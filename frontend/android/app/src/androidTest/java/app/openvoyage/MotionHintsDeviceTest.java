package app.openvoyage;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.ContextWrapper;
import android.database.DatabaseErrorHandler;
import android.database.sqlite.SQLiteDatabase;
import android.location.Location;
import android.os.SystemClock;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import com.google.android.gms.location.ActivityTransition;
import com.google.android.gms.location.ActivityTransitionEvent;
import com.google.android.gms.location.DetectedActivity;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.File;
import java.lang.reflect.Field;
import java.util.Arrays;
import java.util.Objects;
import java.util.UUID;

/**
 * Activity hints on a real device: samples carry no activity without Play
 * Services or the permission, and the hint reaches the upload queue when
 * transitions are known.
 */
@RunWith(AndroidJUnit4.class)
public class MotionHintsDeviceTest {
    private Context context;
    private TrackingStore store;
    private TrackingStore previousStore;
    private File directory;

    @Before
    public void prepare() throws Exception {
        Context target = InstrumentationRegistry.getInstrumentation().getTargetContext();
        directory = new File(target.getCacheDir(), "motion-hints-test-" + UUID.randomUUID());
        assertTrue(directory.mkdirs());
        context = new ContextWrapper(target) {
            @Override
            public File getDatabasePath(String name) {
                return new File(directory, name);
            }

            @Override
            public SQLiteDatabase openOrCreateDatabase(
                    String name, int mode, SQLiteDatabase.CursorFactory factory) {
                return SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name), factory);
            }

            @Override
            public SQLiteDatabase openOrCreateDatabase(
                    String name, int mode, SQLiteDatabase.CursorFactory factory,
                    DatabaseErrorHandler handler) {
                return SQLiteDatabase.openOrCreateDatabase(
                        getDatabasePath(name).getPath(), factory, handler);
            }
        };
        store = new TrackingStore(context);
        Field instance = TrackingStore.class.getDeclaredField("instance");
        instance.setAccessible(true);
        previousStore = (TrackingStore) instance.get(null);
        instance.set(null, store);
        store.setMeta("identity", "user");
        MotionHints.reset(context);
    }

    @After
    public void clean() throws Exception {
        MotionHints.stop(context);
        MotionHints.reset(context);
        store.close();
        Field instance = TrackingStore.class.getDeclaredField("instance");
        instance.setAccessible(true);
        instance.set(null, previousStore);
        for (File file : Objects.requireNonNull(directory.listFiles())) assertTrue(file.delete());
        assertTrue(directory.delete());
    }

    private String begin() throws Exception {
        return store.begin(new JSONObject()
                .put("sessionId", UUID.randomUUID().toString())
                .put("userId", "user")
                .put("tripId", UUID.randomUUID().toString())
                .put("tripTitle", "Hints test")
                .put("apiBaseUrl", "http://127.0.0.1:9"))
                .getString("sessionId");
    }

    private static Location fix(double latitude, long elapsedMs) {
        Location fix = new Location("gps");
        fix.setElapsedRealtimeNanos(elapsedMs * 1_000_000L);
        fix.setTime(System.currentTimeMillis());
        fix.setLatitude(latitude);
        fix.setLongitude(5.5);
        fix.setAccuracy(8);
        return fix;
    }

    /** Records two fixes a minute apart and returns the queued samples. */
    private JSONArray recordTwoFixes(String id, long startMs) throws Exception {
        assertTrue(store.accept(fix(51.5, startMs), "high", 1000, 0, true));
        assertTrue(store.accept(fix(51.51, startMs + 60_000L), "high", 1000, 0, true));
        return store.batch(id);
    }

    @Test
    public void withoutPlayServicesOrPermissionSamplesHaveNoActivity() throws Exception {
        // Without Play Services (AOSP) or without the grant, starting hints
        // leaves them off. With both, this device can't show that case.
        if (!MotionHints.isAvailable(context)) {
            MotionHints.start(context);
            assertFalse(context.getSharedPreferences("openvoyage-motion-hints", Context.MODE_PRIVATE)
                    .getBoolean("active", true));
        }
        assertNoActivityWhileHintsAreOff();
    }

    @Test
    public void samplesHaveNoActivityWhileHintsAreOff() throws Exception {
        // Hints off (the setting, a failed request, or no Play Services): even
        // known transitions never reach a sample.
        context.getSharedPreferences("openvoyage-motion-hints", Context.MODE_PRIVATE)
                .edit().putBoolean("active", false).commit();
        assertNoActivityWhileHintsAreOff();
    }

    private void assertNoActivityWhileHintsAreOff() throws Exception {
        String id = begin();
        long now = SystemClock.elapsedRealtime();
        MotionHints.record(context, Arrays.asList(new ActivityTransitionEvent(
                DetectedActivity.IN_VEHICLE, ActivityTransition.ACTIVITY_TRANSITION_ENTER,
                (now - 120_000L) * 1_000_000L)));
        JSONArray samples = recordTwoFixes(id, now + 1_000L);
        assertEquals(2, samples.length());
        for (int index = 0; index < samples.length(); index++) {
            assertFalse(samples.getJSONObject(index).has("activity"));
            assertFalse(samples.getJSONObject(index).has("travel_mode"));
        }
    }

    @Test
    public void knownTransitionsReachTheQueuedSample() throws Exception {
        // Simulates a granted, working listener: emulators produce no real
        // activity recognition events.
        context.getSharedPreferences("openvoyage-motion-hints", Context.MODE_PRIVATE)
                .edit().putBoolean("active", true).commit();
        String id = begin();
        long now = SystemClock.elapsedRealtime();
        MotionHints.record(context, Arrays.asList(
                new ActivityTransitionEvent(DetectedActivity.STILL,
                        ActivityTransition.ACTIVITY_TRANSITION_ENTER, (now - 600_000L) * 1_000_000L),
                new ActivityTransitionEvent(DetectedActivity.IN_VEHICLE,
                        ActivityTransition.ACTIVITY_TRANSITION_ENTER, (now + 20_000L) * 1_000_000L)));
        JSONArray samples = recordTwoFixes(id, now + 1_000L);
        // The first fix has no hop, so no activity; the second was a drive.
        assertFalse(samples.getJSONObject(0).has("activity"));
        assertEquals("VEHICLE", samples.getJSONObject(1).getString("activity"));
    }
}
