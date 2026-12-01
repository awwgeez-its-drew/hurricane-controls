package com.hurricanecontrols.dashboard;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * The bridge between the web UI's "Phone alerts" card (mobile/src/ntfy-card.js) and the native
 * receiver (NtfyService). The receiver runs on its own, so this only configures and reports on it.
 */
@CapacitorPlugin(
    name = "HcNtfy",
    permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class NtfyPlugin extends Plugin {

    /** When the app opens, bring the listener back if it was switched on but is not running. */
    @Override
    public void load() {
        Context c = getContext();
        if (new NtfyConfig(c).enabled() && !NtfyService.running) {
            try {
                NtfyService.start(c);
            } catch (RuntimeException ignored) {
                // surfaced by status(): the service simply is not running
            }
        }
    }

    @PluginMethod
    public void getConfig(PluginCall call) {
        NtfyConfig cfg = new NtfyConfig(getContext());
        JSObject o = new JSObject();
        o.put("enabled", cfg.enabled());
        o.put("server", cfg.server());
        o.put("topic", cfg.topic());
        o.put("hasToken", cfg.hasToken());
        call.resolve(o);
    }

    @PluginMethod
    public void setConfig(PluginCall call) {
        String server = NtfyProtocol.normalizeServer(call.getString("server", "https://ntfy.sh"));
        String topic = call.getString("topic", "");
        topic = topic == null ? "" : topic.trim();
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        if (server == null) {
            call.reject("The server must be a web address such as https://ntfy.sh");
            return;
        }
        if (enabled && !NtfyProtocol.validTopic(topic)) {
            call.reject("The topic may only contain letters, digits, - and _");
            return;
        }
        // token: not supplied = keep the stored one; "" = remove it; anything else = replace it
        String token = call.hasOption("token") ? call.getString("token", "") : null;
        Context c = getContext();
        try {
            new NtfyConfig(c).save(enabled, server, topic, token);
        } catch (Exception e) {
            call.reject("Could not save the settings: " + e.getMessage(), e);
            return;
        }
        // Restart so a changed server/topic/token takes effect straight away.
        NtfyService.stop(c);
        if (enabled) {
            try {
                NtfyService.start(c);
            } catch (RuntimeException e) {
                call.reject("Saved, but Android would not start the listener: " + e.getMessage(), e);
                return;
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        Context c = getContext();
        NtfyConfig cfg = new NtfyConfig(c);
        JSObject o = new JSObject();
        boolean running = NtfyService.running;
        if (running) {
            o.put("state", NtfyService.state);
            o.put("detail", NtfyService.detail);
        } else {
            o.put("state", "stopped");
            o.put("detail", cfg.enabled() ? "Not running. It restarts when you open the app." : "");
        }
        o.put("lastMessageAt", cfg.lastMessageAt());
        o.put("notificationsAllowed", NotificationManagerCompat.from(c).areNotificationsEnabled());
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        o.put("batteryRestricted", pm != null && !pm.isIgnoringBatteryOptimizations(c.getPackageName()));
        call.resolve(o);
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
            JSObject o = new JSObject();
            o.put("granted", true);
            call.resolve(o);
            return;
        }
        requestPermissionForAlias("notifications", call, "notificationsPermissionResult");
    }

    @PermissionCallback
    private void notificationsPermissionResult(PluginCall call) {
        JSObject o = new JSObject();
        o.put("granted", getPermissionState("notifications") == PermissionState.GRANTED);
        call.resolve(o);
    }

    /** Asks Android to let the app keep its connection while the phone is idle (a system dialog). */
    @PluginMethod
    public void requestBatteryExemption(PluginCall call) {
        Context c = getContext();
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + c.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(i);
        } catch (ActivityNotFoundException | SecurityException e) {
            Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);   // the list version
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                c.startActivity(i);
            } catch (ActivityNotFoundException ignored) {
                call.reject("Open Android Settings > Apps > Hurricane Controls > Battery and choose Unrestricted.");
                return;
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void sendLocalTest(PluginCall call) {
        NtfyNotifier.showTest(getContext());
        call.resolve();
    }

    /** Opens the official ntfy app's subscribe dialog for this server and topic (or its download page). */
    @PluginMethod
    public void openNtfyApp(PluginCall call) {
        Context c = getContext();
        String link = NtfyProtocol.appDeepLink(call.getString("server", "https://ntfy.sh"), call.getString("topic", ""));
        try {
            Intent i = link != null
                ? new Intent(Intent.ACTION_VIEW, Uri.parse(link))
                : new Intent(Intent.ACTION_VIEW, Uri.parse("https://ntfy.sh/app"));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(i);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            try {
                Intent store = new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=io.heckel.ntfy"));
                store.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                c.startActivity(store);
                call.resolve();
            } catch (ActivityNotFoundException e2) {
                call.reject("The ntfy app is not installed, and no app could open its download page.");
            }
        }
    }
}
