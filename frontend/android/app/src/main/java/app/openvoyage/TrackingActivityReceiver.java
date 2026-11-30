package app.openvoyage;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import com.google.android.gms.location.ActivityTransitionResult;

/** Receives activity recognition transitions for {@link MotionHints}. Not exported. */
public class TrackingActivityReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!ActivityTransitionResult.hasResult(intent)) return;
        ActivityTransitionResult result = ActivityTransitionResult.extractResult(intent);
        if (result == null) return;
        MotionHints.record(context.getApplicationContext(), result.getTransitionEvents());
    }
}
