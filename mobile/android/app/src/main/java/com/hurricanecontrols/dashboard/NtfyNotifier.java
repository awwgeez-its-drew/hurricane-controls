package com.hurricanecontrols.dashboard;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

/** Builds the notifications: one Android channel per ntfy priority level, plus the quiet "listening" one. */
final class NtfyNotifier {
    static final String CH_LISTEN = "hc_listening";
    private static final String CH_URGENT = "hc_alert_urgent";
    private static final String CH_HIGH = "hc_alert_high";
    private static final String CH_DEFAULT = "hc_alert_default";
    private static final String CH_LOW = "hc_alert_low";
    private static final String CH_MIN = "hc_alert_min";

    private NtfyNotifier() {}

    static void ensureChannels(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;

        NotificationChannel listen = new NotificationChannel(CH_LISTEN, "Listening for alerts", NotificationManager.IMPORTANCE_MIN);
        listen.setDescription("The small permanent notification that shows the app is waiting for alerts.");
        listen.setShowBadge(false);
        nm.createNotificationChannel(listen);

        // Priority 5. Plays the alarm sound and vibrates; counts as an alarm for Do Not Disturb.
        NotificationChannel urgent = new NotificationChannel(CH_URGENT, "Urgent alerts (priority 5)", NotificationManager.IMPORTANCE_HIGH);
        urgent.setDescription("Tornado emergencies and siren activations. Loud, with the alarm sound.");
        urgent.enableVibration(true);
        urgent.setVibrationPattern(new long[] {0, 600, 200, 600, 200, 600});
        Uri alarm = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
        if (alarm == null) alarm = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        urgent.setSound(alarm, new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build());
        urgent.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(urgent);

        NotificationChannel high = new NotificationChannel(CH_HIGH, "High priority alerts (priority 4)", NotificationManager.IMPORTANCE_HIGH);
        high.setDescription("Warnings and faults. Pops up with the normal notification sound.");
        nm.createNotificationChannel(high);

        NotificationChannel def = new NotificationChannel(CH_DEFAULT, "Normal alerts (priority 3)", NotificationManager.IMPORTANCE_DEFAULT);
        def.setDescription("Routine messages such as watches, stops and status.");
        nm.createNotificationChannel(def);

        NotificationChannel low = new NotificationChannel(CH_LOW, "Low priority alerts (priority 2)", NotificationManager.IMPORTANCE_LOW);
        low.setDescription("Quiet: no sound.");
        nm.createNotificationChannel(low);

        NotificationChannel min = new NotificationChannel(CH_MIN, "Minimal alerts (priority 1)", NotificationManager.IMPORTANCE_MIN);
        min.setDescription("Silent, no pop-up.");
        nm.createNotificationChannel(min);
    }

    private static final int ACCENT = 0xFFE0A800;   // siren yellow; tints the small icon in the shade

    /** The full-colour siren (same art as the app icon), shown beside the alert text. */
    private static Bitmap largeIcon(Context c) {
        try { return BitmapFactory.decodeResource(c.getResources(), R.mipmap.ic_launcher); } catch (RuntimeException e) { return null; }
    }

    private static PendingIntent openApp(Context c) {
        Intent open = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** The permanent notification the foreground service needs. */
    static Notification listening(Context c, String text) {
        return new NotificationCompat.Builder(c, CH_LISTEN)
                .setSmallIcon(R.drawable.ic_stat_siren)
                .setColor(ACCENT)
                .setContentTitle("Listening for alerts")
                .setContentText(text)
                .setContentIntent(openApp(c))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setPriority(NotificationCompat.PRIORITY_MIN)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .build();
    }

    private static String channelFor(NtfyProtocol.Level level) {
        switch (level) {
            case URGENT: return CH_URGENT;
            case HIGH: return CH_HIGH;
            case LOW: return CH_LOW;
            case MIN: return CH_MIN;
            default: return CH_DEFAULT;
        }
    }

    private static int compatPriority(NtfyProtocol.Level level) {
        switch (level) {
            case URGENT: return NotificationCompat.PRIORITY_MAX;
            case HIGH: return NotificationCompat.PRIORITY_HIGH;
            case LOW: return NotificationCompat.PRIORITY_LOW;
            case MIN: return NotificationCompat.PRIORITY_MIN;
            default: return NotificationCompat.PRIORITY_DEFAULT;
        }
    }

    @SuppressLint("MissingPermission")
    static void show(Context c, NtfyProtocol.Message m) {
        if (ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;                                   // the user has not allowed notifications; nothing we can show
        }
        ensureChannels(c);
        NtfyProtocol.Level level = NtfyProtocol.levelFor(m.priority);
        String title = NtfyProtocol.titleOf(m);
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, channelFor(level))
                .setSmallIcon(R.drawable.ic_stat_siren)
                .setColor(ACCENT)
                .setLargeIcon(largeIcon(c))
                .setContentTitle(title)
                .setContentText(m.body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(m.body))
                .setContentIntent(openApp(c))
                .setAutoCancel(true)
                .setPriority(compatPriority(level));
        if (m.time > 0) b.setWhen(m.time * 1000L).setShowWhen(true);
        if (level == NtfyProtocol.Level.URGENT) {
            b.setCategory(NotificationCompat.CATEGORY_ALARM).setVisibility(NotificationCompat.VISIBILITY_PUBLIC);
        }
        int id = 1000 + (Math.abs(m.id.hashCode()) % 900000);
        NotificationManagerCompat.from(c).notify(id, b.build());
    }

    /** A notification posted locally, to prove notifications and the channels work on this phone. */
    static void showTest(Context c) {
        NtfyProtocol.Message m = new NtfyProtocol.Message();
        m.id = "test-" + System.currentTimeMillis();
        m.title = "Hurricane Controls test";
        m.body = "If you can see this, alerts will show up on this phone.";
        m.priority = 4;
        m.time = System.currentTimeMillis() / 1000;
        m.tags.add("bell");
        show(c, m);
    }
}
