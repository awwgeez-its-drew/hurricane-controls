package com.hurricanecontrols.dashboard;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * The receiver's settings, in app-private storage so the background service can read them with the
 * app closed. The access token is encrypted with a Keystore key (see Vault); everything else is
 * not secret (a server URL and a topic name).
 */
final class NtfyConfig {
    private static final String PREFS = "hc_ntfy";
    private final SharedPreferences p;

    NtfyConfig(Context context) {
        p = context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    boolean enabled() { return p.getBoolean("enabled", false); }
    String server() { return p.getString("server", "https://ntfy.sh"); }
    String topic() { return p.getString("topic", ""); }
    boolean hasToken() { return !p.getString("token", "").isEmpty(); }
    String lastId() { return p.getString("lastId", ""); }
    long lastMessageAt() { return p.getLong("lastMessageAt", 0); }

    /** The decrypted token, or "" if there is none (or it can no longer be decrypted). */
    String token() {
        String enc = p.getString("token", "");
        if (enc.isEmpty()) return "";
        try {
            return Vault.decrypt(enc);
        } catch (Exception e) {
            return "";
        }
    }

    /**
     * @param token null = keep the stored token, "" = remove it, anything else = replace it
     */
    void save(boolean enabled, String server, String topic, String token) throws Exception {
        boolean changed = !server.equals(server()) || !topic.equals(topic());
        SharedPreferences.Editor ed = p.edit();
        ed.putBoolean("enabled", enabled).putString("server", server).putString("topic", topic);
        if (token != null) {
            if (token.isEmpty()) ed.remove("token"); else ed.putString("token", Vault.encrypt(token));
            changed = true;
        }
        if (changed) ed.remove("lastId");          // a different subscription: don't resume another one's position
        ed.apply();
    }

    void setLast(String id, long unixSeconds) {
        p.edit().putString("lastId", id).putLong("lastMessageAt", unixSeconds).apply();
    }
}
