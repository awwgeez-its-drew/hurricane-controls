package com.hurricanecontrols.dashboard;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.UnsupportedEncodingException;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.List;

/**
 * Everything about ntfy that does not need Android: parsing the JSON event stream, building the
 * subscribe URL, mapping priority and tags to what the phone shows, and the reconnect back-off.
 * Kept free of Android classes so it is unit-tested with a plain JDK (mobile/android-tests/).
 *
 * ntfy's subscribe stream is one JSON object per line: "open", "keepalive" (about every 45 s)
 * and "message" events. Reference: https://docs.ntfy.sh/subscribe/api/#json-stream
 */
final class NtfyProtocol {
    private NtfyProtocol() {}

    /** Notification weight. Maps to an Android channel in NtfyNotifier. */
    enum Level { MIN, LOW, DEFAULT, HIGH, URGENT }

    enum Kind { OPEN, KEEPALIVE, MESSAGE, OTHER }

    static final class Message {
        String id = "";
        String topic = "";
        String title = "";
        String body = "";
        long time;                       // unix seconds
        int priority = 3;                // 1 (min) .. 5 (max), ntfy's own scale
        final List<String> tags = new ArrayList<>();
    }

    static final class Event {
        final Kind kind;
        final Message message;           // only for Kind.MESSAGE
        Event(Kind kind, Message message) { this.kind = kind; this.message = message; }
    }

    /** One line of the stream. Returns null for a blank or unparseable line (never throws). */
    static Event parseLine(String line) {
        if (line == null) return null;
        String s = line.trim();
        if (s.isEmpty() || s.charAt(0) != '{') return null;
        final JSONObject o;
        try {
            o = new JSONObject(s);
        } catch (JSONException e) {
            return null;
        }
        String ev = o.optString("event", "");
        switch (ev) {
            case "open": return new Event(Kind.OPEN, null);
            case "keepalive": return new Event(Kind.KEEPALIVE, null);
            case "message": break;
            default: return new Event(Kind.OTHER, null);   // message_delete, message_clear, poll_request, ...
        }
        Message m = new Message();
        m.id = o.optString("id", "");
        m.topic = o.optString("topic", "");
        m.title = o.optString("title", "");
        m.body = o.optString("message", "");
        m.time = o.optLong("time", 0);
        int p = o.optInt("priority", 3);
        m.priority = Math.max(1, Math.min(5, p));
        JSONArray tags = o.optJSONArray("tags");
        if (tags != null) {
            for (int i = 0; i < tags.length(); i++) {
                String t = tags.optString(i, "");
                if (!t.isEmpty()) m.tags.add(t);
            }
        }
        return new Event(Kind.MESSAGE, m);
    }

    static Level levelFor(int priority) {
        switch (priority) {
            case 1: return Level.MIN;
            case 2: return Level.LOW;
            case 4: return Level.HIGH;
            case 5: return Level.URGENT;
            default: return Level.DEFAULT;
        }
    }

    /** The few emoji tags the Weather Watcher and main board use, plus common ntfy ones. */
    static String emojiFor(String tag) {
        switch (tag) {
            case "rotating_light": return "🚨";     // 🚨
            case "warning": return "⚠️";            // ⚠️
            case "white_check_mark": return "✅";         // ✅
            case "eye": return "👁️";          // 👁️
            case "tornado": return "🌪️";      // 🌪️
            case "cloud_with_lightning": return "🌩️";
            case "skull": return "💀";
            case "fire": return "🔥";
            case "loudspeaker": return "📢";
            case "bell": return "🔔";
            default: return "";
        }
    }

    static String emojiPrefix(List<String> tags) {
        StringBuilder sb = new StringBuilder();
        for (String t : tags) {
            String e = emojiFor(t);
            if (!e.isEmpty()) sb.append(e).append(' ');
        }
        return sb.toString();
    }

    /** Notification title: the message title, or the topic when there is none. */
    static String titleOf(Message m) {
        String t = emojiPrefix(m.tags) + (m.title.isEmpty() ? m.topic : m.title);
        return t.trim();
    }

    /** URL-encode as UTF-8. Uses the String overload: the Charset overload needs Android 13+. */
    private static String enc(String s) {
        try {
            return URLEncoder.encode(s, "UTF-8");
        } catch (UnsupportedEncodingException e) {
            throw new IllegalStateException(e);       // UTF-8 is always supported
        }
    }

    /** Trim and strip trailing slashes. Returns null if it is not an http(s) URL with a host. */
    static String normalizeServer(String server) {
        if (server == null) return null;
        String s = server.trim();
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        if (!s.matches("(?i)^https?://[^/\\s?#]+(/[^\\s?#]*)?$")) return null;
        return s;
    }

    /** Topic names are letters, digits, underscore and dash; comma separates several. */
    static boolean validTopic(String topic) {
        return topic != null && topic.trim().matches("[A-Za-z0-9_-]{1,64}(,[A-Za-z0-9_-]{1,64})*");
    }

    /**
     * The stream URL. {@code since} is a message id, a unix timestamp or "all"; without it the
     * server replays nothing, so a fresh subscription only shows new alerts.
     */
    static String streamUrl(String server, String topic, String since) {
        String base = normalizeServer(server);
        if (base == null || !validTopic(topic)) throw new IllegalArgumentException("bad server or topic");
        StringBuilder path = new StringBuilder();
        for (String part : topic.trim().split(",")) {
            if (path.length() > 0) path.append(',');
            path.append(enc(part));
        }
        String url = base + "/" + path + "/json";
        if (since != null && !since.isEmpty()) url += "?since=" + enc(since);
        return url;
    }

    /** Reconnect delay: 2 s, 4 s, 8 s ... capped at 60 s. */
    static long backoffMillis(int failures) {
        if (failures <= 0) return 2000;
        long ms = 2000L << Math.min(failures - 1, 5);      // 2,4,8,16,32,64 -> capped below
        return Math.min(ms, 60000L);
    }

    /** ntfy:// deep link that opens the official app's subscribe dialog. */
    static String appDeepLink(String server, String topic) {
        String base = normalizeServer(server);
        if (base == null || !validTopic(topic)) return null;
        boolean secure = base.regionMatches(true, 0, "https://", 0, 8);
        String host = base.substring(secure ? 8 : 7);
        return "ntfy://" + host + "/" + topic.trim() + (secure ? "" : "?secure=false");
    }

    /** What a stream failure means for the user, in plain words. */
    static String explainHttp(int code) {
        if (code == 401 || code == 403) return "The server refused access. Check the access token.";
        if (code == 404) return "The server could not find that topic.";
        if (code == 429) return "The server is limiting requests. Retrying shortly.";
        if (code >= 500) return "The server had a problem (HTTP " + code + "). Retrying.";
        return "Unexpected answer from the server (HTTP " + code + ").";
    }
}
