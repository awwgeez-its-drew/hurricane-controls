package com.hurricanecontrols.dashboard;

import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.IBinder;

import androidx.core.content.ContextCompat;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;

/**
 * Keeps one streaming connection to the user's ntfy topic and turns each message into a notification.
 * Runs as a foreground service (the permanent "Listening for alerts" notification) so Android lets it
 * keep a network connection while the app is closed.
 *
 * Reconnects with back-off, and immediately when the network comes back. After a reconnect it asks the
 * server for everything since the last message it saw, so alerts that arrived while the phone was
 * offline are not lost (ntfy.sh keeps messages for about 12 hours).
 */
public class NtfyService extends Service {
    private static final int FG_ID = 1;

    // Read by NtfyPlugin.status(). "stopped" | "connecting" | "listening" | "error"
    static volatile boolean running = false;
    static volatile String state = "stopped";
    static volatile String detail = "";

    private volatile boolean stopping = false;
    private Thread worker;
    private final Object wake = new Object();
    private volatile HttpURLConnection conn;
    private ConnectivityManager cm;
    private ConnectivityManager.NetworkCallback netCb;

    static void start(Context c) {
        ContextCompat.startForegroundService(c, new Intent(c, NtfyService.class));
    }

    static void stop(Context c) {
        c.stopService(new Intent(c, NtfyService.class));
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        NtfyNotifier.ensureChannels(this);
        android.app.Notification n = NtfyNotifier.listening(this, "Starting…");
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(FG_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(FG_ID, n);
        }
        running = true;
        if (worker == null || !worker.isAlive()) {
            stopping = false;
            worker = new Thread(this::loop, "ntfy-listener");
            worker.start();
        }
        registerNetworkWatcher();
        return START_STICKY;                          // if Android kills the process, bring the service back
    }

    @Override
    public void onDestroy() {
        stopping = true;
        unregisterNetworkWatcher();
        wakeUp();
        closeConnection();
        running = false;
        state = "stopped";
        detail = "";
        super.onDestroy();
    }

    // ── connection loop (worker thread) ──────────────────────────────────────
    private void loop() {
        NtfyConfig cfg = new NtfyConfig(this);
        int failures = 0;
        while (!stopping) {
            String server = cfg.server();
            String topic = cfg.topic();
            if (!cfg.enabled() || NtfyProtocol.normalizeServer(server) == null || !NtfyProtocol.validTopic(topic)) {
                setState("stopped", "Not set up");
                stopSelf();
                return;
            }
            try {
                setState("connecting", "Connecting to " + NtfyProtocol.normalizeServer(server) + "…");
                String since = cfg.lastId().isEmpty() ? String.valueOf(System.currentTimeMillis() / 1000) : cfg.lastId();
                HttpURLConnection c = (HttpURLConnection) new URL(NtfyProtocol.streamUrl(server, topic, since)).openConnection();
                conn = c;
                c.setConnectTimeout(15000);
                c.setReadTimeout(90000);                // the server sends a keepalive about every 45 s
                c.setRequestProperty("User-Agent", "HurricaneControls-Android");
                c.setRequestProperty("Accept", "application/x-ndjson");
                String token = cfg.token();
                if (!token.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + token);

                int code = c.getResponseCode();
                if (code != 200) {
                    setState("error", NtfyProtocol.explainHttp(code));
                    failures++;
                    sleepFor((code == 401 || code == 403) ? 60000 : NtfyProtocol.backoffMillis(failures));
                    continue;
                }
                setState("listening", "Connected to " + NtfyProtocol.normalizeServer(server));
                try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while (!stopping && (line = r.readLine()) != null) {
                        NtfyProtocol.Event e = NtfyProtocol.parseLine(line);
                        if (e == null) continue;
                        failures = 0;
                        if (e.kind == NtfyProtocol.Kind.MESSAGE && e.message != null) {
                            cfg.setLast(e.message.id, e.message.time > 0 ? e.message.time : System.currentTimeMillis() / 1000);
                            NtfyNotifier.show(this, e.message);
                        }
                    }
                }
                if (!stopping) sleepFor(NtfyProtocol.backoffMillis(0));     // the server closed the stream: reconnect shortly
            } catch (SocketTimeoutException e) {
                if (stopping) break;
                setState("connecting", "No data from the server, reconnecting…");
                sleepFor(NtfyProtocol.backoffMillis(0));
            } catch (UnknownHostException e) {
                if (stopping) break;
                failures++;
                setState("error", "Can't find the server. Is the phone online?");
                sleepFor(NtfyProtocol.backoffMillis(failures));
            } catch (IOException e) {
                if (stopping) break;
                failures++;
                setState("error", "Connection lost: " + e.getMessage());
                sleepFor(NtfyProtocol.backoffMillis(failures));
            } catch (RuntimeException e) {
                if (stopping) break;
                failures++;
                setState("error", "Unexpected problem: " + e.getMessage());
                sleepFor(NtfyProtocol.backoffMillis(failures));
            } finally {
                closeConnection();
            }
        }
    }

    private void setState(String s, String d) {
        state = s;
        detail = d;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null && !stopping) nm.notify(FG_ID, NtfyNotifier.listening(this, d));
    }

    private void closeConnection() {
        HttpURLConnection c = conn;
        conn = null;
        if (c != null) c.disconnect();
    }

    /** Sleeps, but wakes at once when the network comes back or the service is stopped. */
    private void sleepFor(long ms) {
        synchronized (wake) {
            try {
                wake.wait(ms);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
    }

    private void wakeUp() {
        synchronized (wake) { wake.notifyAll(); }
    }

    // ── network changes ──────────────────────────────────────────────────────
    private void registerNetworkWatcher() {
        if (netCb != null) return;
        try {
            cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            netCb = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) { wakeUp(); }
            };
            cm.registerDefaultNetworkCallback(netCb);
        } catch (RuntimeException e) {
            netCb = null;                              // optional nicety; the back-off still reconnects
        }
    }

    private void unregisterNetworkWatcher() {
        if (cm != null && netCb != null) {
            try { cm.unregisterNetworkCallback(netCb); } catch (RuntimeException ignored) { /* already gone */ }
        }
        netCb = null;
    }
}
