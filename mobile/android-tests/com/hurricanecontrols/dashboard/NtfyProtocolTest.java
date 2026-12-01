package com.hurricanecontrols.dashboard;

import java.util.Arrays;

/** Plain-JDK test for NtfyProtocol (no Android, no JUnit). Run: android-tests/run.sh */
public final class NtfyProtocolTest {
    private static int failures = 0;
    private static int checks = 0;

    private static void check(boolean ok, String what) {
        checks++;
        if (!ok) { failures++; System.out.println("FAIL: " + what); }
    }
    private static void eq(Object got, Object want, String what) {
        checks++;
        if (!(got == null ? want == null : got.equals(want))) { failures++; System.out.println("FAIL: " + what + "\n   got : " + got + "\n   want: " + want); }
    }

    public static void main(String[] args) {
        // ── parsing ──
        NtfyProtocol.Event e = NtfyProtocol.parseLine("{\"id\":\"abc\",\"time\":1700000000,\"event\":\"message\",\"topic\":\"siren\",\"priority\":5,\"tags\":[\"rotating_light\",\"tornado\"],\"title\":\"ATTACK activated\",\"message\":\"Tornado Emergency - CATASTROPHIC\"}");
        check(e != null && e.kind == NtfyProtocol.Kind.MESSAGE, "message event");
        eq(e.message.id, "abc", "id"); eq(e.message.topic, "siren", "topic"); eq(e.message.priority, 5, "priority");
        eq(e.message.title, "ATTACK activated", "title"); eq(e.message.body, "Tornado Emergency - CATASTROPHIC", "body");
        eq(e.message.time, 1700000000L, "time"); eq(e.message.tags, Arrays.asList("rotating_light", "tornado"), "tags");
        eq(NtfyProtocol.titleOf(e.message), "\uD83D\uDEA8 \uD83C\uDF2A\uFE0F ATTACK activated", "title carries the tag emoji");

        NtfyProtocol.Event d = NtfyProtocol.parseLine("{\"id\":\"x\",\"event\":\"message\",\"topic\":\"t\",\"message\":\"hi\"}");
        eq(d.message.priority, 3, "default priority is 3"); eq(NtfyProtocol.titleOf(d.message), "t", "no title falls back to the topic");
        eq(NtfyProtocol.parseLine("{\"event\":\"message\",\"priority\":99,\"message\":\"m\"}").message.priority, 5, "priority clamped high");
        eq(NtfyProtocol.parseLine("{\"event\":\"message\",\"priority\":-3,\"message\":\"m\"}").message.priority, 1, "priority clamped low");
        eq(NtfyProtocol.parseLine("{\"event\":\"keepalive\",\"topic\":\"t\"}").kind, NtfyProtocol.Kind.KEEPALIVE, "keepalive");
        eq(NtfyProtocol.parseLine("{\"event\":\"open\",\"topic\":\"t\"}").kind, NtfyProtocol.Kind.OPEN, "open");
        eq(NtfyProtocol.parseLine("{\"event\":\"message_delete\",\"topic\":\"t\"}").kind, NtfyProtocol.Kind.OTHER, "other events are ignored, not errors");
        check(NtfyProtocol.parseLine("") == null && NtfyProtocol.parseLine("   ") == null && NtfyProtocol.parseLine(null) == null, "blank lines");
        check(NtfyProtocol.parseLine("not json") == null && NtfyProtocol.parseLine("{broken") == null && NtfyProtocol.parseLine("[1,2]") == null, "garbage never throws");
        eq(NtfyProtocol.parseLine("{\"event\":\"message\",\"message\":\"caf\u00e9 \u2603 \\u00fc\"}").message.body, "caf\u00e9 \u2603 \u00fc", "unicode body");
        eq(NtfyProtocol.parseLine("{\"event\":\"message\",\"tags\":[\"\",\"warning\"],\"message\":\"m\"}").message.tags, Arrays.asList("warning"), "empty tags dropped");

        // ── priority -> level ──
        eq(NtfyProtocol.levelFor(1), NtfyProtocol.Level.MIN, "1"); eq(NtfyProtocol.levelFor(2), NtfyProtocol.Level.LOW, "2");
        eq(NtfyProtocol.levelFor(3), NtfyProtocol.Level.DEFAULT, "3"); eq(NtfyProtocol.levelFor(4), NtfyProtocol.Level.HIGH, "4");
        eq(NtfyProtocol.levelFor(5), NtfyProtocol.Level.URGENT, "5");

        // ── URLs ──
        eq(NtfyProtocol.streamUrl("https://ntfy.sh", "mytopic", "1700000000"), "https://ntfy.sh/mytopic/json?since=1700000000", "stream url");
        eq(NtfyProtocol.streamUrl(" https://ntfy.example.com/ ", "a_b-c", "xE73Iyuabi"), "https://ntfy.example.com/a_b-c/json?since=xE73Iyuabi", "trims, drops trailing slash, message id as since");
        eq(NtfyProtocol.streamUrl("http://192.168.1.9:8080", "t1,t2", ""), "http://192.168.1.9:8080/t1,t2/json", "no since, several topics keep the comma");
        eq(NtfyProtocol.streamUrl("https://x.org/base", "t", "a b"), "https://x.org/base/t/json?since=a+b", "since is encoded");
        for (String bad : new String[] {"", "ntfy.sh", "ftp://x", "https://", "https:// x", "https://x/?q=1", "javascript:alert(1)"}) {
            check(NtfyProtocol.normalizeServer(bad) == null, "rejects server '" + bad + "'");
        }
        for (String bad : new String[] {"", "a b", "../x", "a/b", "a?b", "x".repeat(65), "a,,b", ",a"}) {
            check(!NtfyProtocol.validTopic(bad), "rejects topic '" + bad + "'");
        }
        boolean threw = false;
        try { NtfyProtocol.streamUrl("https://ntfy.sh", "bad topic", ""); } catch (IllegalArgumentException x) { threw = true; }
        check(threw, "a bad topic can never reach a URL");
        eq(NtfyProtocol.appDeepLink("https://ntfy.sh", "mytopic"), "ntfy://ntfy.sh/mytopic", "deep link, https");
        eq(NtfyProtocol.appDeepLink("http://192.168.1.9:8080", "mytopic"), "ntfy://192.168.1.9:8080/mytopic?secure=false", "deep link, plain http");
        check(NtfyProtocol.appDeepLink("nonsense", "t") == null, "no deep link for a bad server");

        // ── back-off ──
        long[] want = {2000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000};
        for (int i = 0; i < want.length; i++) eq(NtfyProtocol.backoffMillis(i), want[i], "backoff(" + i + ")");
        long prev = 0;
        for (int i = 0; i < 40; i++) { long b = NtfyProtocol.backoffMillis(i); check(b >= prev && b <= 60000, "backoff monotonic and capped at " + i); prev = b; }

        // ── explanations ──
        check(NtfyProtocol.explainHttp(401).contains("token") && NtfyProtocol.explainHttp(403).contains("token"), "auth failure mentions the token");
        check(NtfyProtocol.explainHttp(503).contains("503"), "server error includes the code");

        System.out.println(failures == 0 ? "ntfy protocol: all " + checks + " checks passed" : failures + " of " + checks + " checks FAILED");
        System.exit(failures == 0 ? 0 : 1);
    }
}
