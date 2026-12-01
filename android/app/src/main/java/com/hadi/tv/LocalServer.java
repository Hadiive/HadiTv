package com.hadi.tv;

import android.content.res.AssetManager;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * سيرفر محلي داخل التطبيق (نفس hadi_tv.py):
 *  - يقدم ملفات الواجهة من assets/web
 *  - /p?u=   يمرر البث ويعدل روابط m3u8
 *  - /raw?u= يمرر القوائم والـ API بدون تعديل
 */
public class LocalServer {
    private static final String UA = "VLC/3.0.20 LibVLC/3.0.20";
    private static final Pattern URI_ATTR = Pattern.compile("URI=\"([^\"]+)\"");
    private static final int MAX_FULL = 40 * 1024 * 1024;

    private final AssetManager assets;
    private java.io.File webRoot;          // للاختبار على الكمبيوتر بدل assets
    private ServerSocket socket;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private volatile boolean running;

    public LocalServer(AssetManager assets) { this.assets = assets; }
    public LocalServer(java.io.File webRoot) { this.assets = null; this.webRoot = webRoot; }

    /** يحاول البورت الثابت أول (عشان الإعدادات المحفوظة تبقى)، وبعدين غيره. */
    public int start(int preferred) throws IOException {
        IOException last = null;
        for (int p = preferred; p < preferred + 10; p++) {
            try {
                socket = new ServerSocket(p, 64, InetAddress.getByName("127.0.0.1"));
                break;
            } catch (IOException e) { last = e; }
        }
        if (socket == null) throw last;
        running = true;
        Thread t = new Thread(() -> {
            while (running) {
                try {
                    final Socket c = socket.accept();
                    pool.execute(() -> handle(c));
                } catch (IOException e) {
                    if (!running) return;
                }
            }
        }, "hadi-server");
        t.setDaemon(true);
        t.start();
        return socket.getLocalPort();
    }

    public void stop() {
        running = false;
        try { socket.close(); } catch (Exception ignored) { }
        pool.shutdownNow();
    }

    // ------------------------------------------------------------------
    private void handle(Socket c) {
        try {
            c.setSoTimeout(30000);
            InputStream in = c.getInputStream();
            OutputStream out = c.getOutputStream();
            String requestLine = readLine(in);
            if (requestLine == null) return;
            Map<String, String> headers = new HashMap<>();
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int i = line.indexOf(':');
                if (i > 0) headers.put(line.substring(0, i).trim().toLowerCase(Locale.ROOT), line.substring(i + 1).trim());
            }
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String target = parts[1];
            String path = target, query = "";
            int q = target.indexOf('?');
            if (q >= 0) { path = target.substring(0, q); query = target.substring(q + 1); }

            if (path.equals("/p") || path.equals("/raw") || path.equals("/ts")) {
                String u = param(query, "u");
                if (u == null || !(u.startsWith("http://") || u.startsWith("https://"))) {
                    send(out, 400, "text/plain", "bad url".getBytes(), null);
                } else if (path.equals("/ts")) {
                    restream(out, u);
                } else {
                    relay(out, u, path.equals("/p"), headers.get("range"));
                }
            } else {
                serveAsset(out, path);
            }
        } catch (Exception ignored) {
        } finally {
            try { c.close(); } catch (IOException ignored) { }
        }
    }

    private static String readLine(InputStream in) throws IOException {
        StringBuilder sb = new StringBuilder();
        int b;
        while ((b = in.read()) != -1) {
            if (b == '\n') break;
            if (b != '\r') sb.append((char) b);
            if (sb.length() > 16384) break;
        }
        if (b == -1 && sb.length() == 0) return null;
        return sb.toString();
    }

    private static String param(String query, String key) throws Exception {
        for (String kv : query.split("&")) {
            int i = kv.indexOf('=');
            if (i > 0 && kv.substring(0, i).equals(key)) return URLDecoder.decode(kv.substring(i + 1), "UTF-8");
        }
        return null;
    }

    private void serveAsset(OutputStream out, String path) throws IOException {
        if (path.equals("/") || path.isEmpty()) path = "/index.html";
        String clean = URLDecoder.decode(path, "UTF-8");
        if (clean.contains("..")) { send(out, 404, "text/plain", "not found".getBytes(), null); return; }
        try (InputStream a = assets != null ? assets.open("web" + clean)
                : new java.io.FileInputStream(new java.io.File(webRoot, clean))) {
            send(out, 200, mime(clean), readAll(a, MAX_FULL), null);
        } catch (IOException e) {
            send(out, 404, "text/plain", "not found".getBytes(), null);
        }
    }

    private static String mime(String p) {
        if (p.endsWith(".html")) return "text/html; charset=utf-8";
        if (p.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (p.endsWith(".css")) return "text/css; charset=utf-8";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".svg")) return "image/svg+xml";
        return "application/octet-stream";
    }

    // ------------------------------------------------------------------
    /** يفتح الرابط ويتبع التحويلات (حتى http↔https) مع إعادة المحاولة. */
    private HttpURLConnection open(String url, String range, int attempts) throws IOException { return open(url, range, attempts, 20000); }
    private HttpURLConnection open(String url, String range, int attempts, int readTimeout) throws IOException {
        IOException last = null;
        for (int a = 0; a < attempts; a++) {
            try {
                String cur = url;
                for (int hop = 0; hop < 6; hop++) {
                    HttpURLConnection h = (HttpURLConnection) new URL(cur).openConnection();
                    h.setInstanceFollowRedirects(false);
                    h.setConnectTimeout(12000);
                    h.setReadTimeout(readTimeout);
                    h.setRequestProperty("User-Agent", UA);
                    h.setRequestProperty("Accept", "*/*");
                    if (range != null) h.setRequestProperty("Range", range);
                    int code = h.getResponseCode();
                    if (code >= 300 && code < 400 && h.getHeaderField("Location") != null) {
                        cur = new URL(new URL(cur), h.getHeaderField("Location")).toString();
                        h.disconnect();
                        continue;
                    }
                    if (code >= 500 && a < attempts - 1) { h.disconnect(); throw new IOException("upstream " + code); }
                    return h;
                }
                throw new IOException("too many redirects");
            } catch (IOException e) {
                last = e;
                try { Thread.sleep(400L * (a + 1)); } catch (InterruptedException ie) { break; }
            }
        }
        throw last;
    }

    private void relay(OutputStream out, String url, boolean rewrite, String range) throws IOException {
        for (int attempt = 0; attempt < 3; attempt++) {
            HttpURLConnection h;
            try {
                h = open(url, range, rewrite ? 4 : 3);
            } catch (IOException e) {
                send(out, 502, "text/plain", ("upstream error: " + e.getMessage()).getBytes(), null);
                return;
            }
            boolean ok = true;
            try {
                int code = h.getResponseCode();
                String finalUrl = h.getURL().toString();
                String ctype = h.getContentType() == null ? "application/octet-stream" : h.getContentType();
                long length = h.getContentLengthLong();
                InputStream body = code >= 400 ? h.getErrorStream() : h.getInputStream();
                if (body == null) { send(out, code, "text/plain", new byte[0], null); return; }
                boolean isList = finalUrl.toLowerCase(Locale.ROOT).split("\\?")[0].contains(".m3u8")
                        || ctype.toLowerCase(Locale.ROOT).contains("mpegurl");

                Map<String, String> extra = new HashMap<>();
                if (h.getHeaderField("Content-Range") != null) extra.put("Content-Range", h.getHeaderField("Content-Range"));
                if (h.getHeaderField("Accept-Ranges") != null) extra.put("Accept-Ranges", h.getHeaderField("Accept-Ranges"));

                if ((length >= 0 && length <= MAX_FULL) || isList) {
                    byte[] data;
                    try {
                        data = readAll(body, MAX_FULL);
                        body.close();
                    } catch (IOException e) {
                        ok = false;
                        if (attempt < 2) continue;            // انقطع بالنص: نعيد الطلب
                        send(out, 502, "text/plain", "truncated".getBytes(), null);
                        return;
                    }
                    if (length >= 0 && data.length < length) {
                        ok = false;
                        if (attempt < 2) continue;
                        send(out, 502, "text/plain", "truncated".getBytes(), null);
                        return;
                    }
                    String head = new String(data, 0, Math.min(data.length, 64), StandardCharsets.UTF_8).trim();
                    if (rewrite && (isList || head.startsWith("#EXTM3U"))) {
                        String text = new String(data, StandardCharsets.UTF_8);
                        if (text.contains("#EXT-X-")) text = rewriteHls(text, finalUrl);
                        send(out, 200, "application/vnd.apple.mpegurl", text.getBytes(StandardCharsets.UTF_8), null);
                    } else {
                        send(out, code, ctype, data, extra);
                    }
                    return;
                }

                // بث مستمر (TS مباشر بدون حجم)
                StringBuilder sb = new StringBuilder();
                sb.append("HTTP/1.0 ").append(code).append(" OK\r\n");
                sb.append("Content-Type: ").append(ctype).append("\r\n");
                for (Map.Entry<String, String> e : extra.entrySet()) sb.append(e.getKey()).append(": ").append(e.getValue()).append("\r\n");
                // الأفلام والحلقات: المشغل لازم يعرف حجم الملف عشان يقدر يقفز فيه (بدونه = شاشة فاضية بدون صوت)
                if (length >= 0) sb.append("Content-Length: ").append(length).append("\r\n");
                sb.append("Cache-Control: no-store\r\nConnection: close\r\n\r\n");
                out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = body.read(buf)) != -1) { out.write(buf, 0, n); out.flush(); }
                body.close();
                return;
            } catch (IOException e) {
                ok = false; throw e;
            } finally {
                if (!ok) h.disconnect();
            }
        }
    }

    // ------------------------------------------------------------------
    /** يحمل ملف كامل مع إعادة المحاولة. يرجع null لو فشل. [0]=data, [1]=finalUrl */
    private Object[] fetch(String url, int attempts) {
        for (int a = 0; a < attempts; a++) {
            HttpURLConnection h = null;
            try {
                h = open(url, null, 2, 10000);   // جزء علّق 10 ثواني = نعيد طلبه بدل ما ننتظر
                int code = h.getResponseCode();
                if (code >= 400) { if (code < 500) return null; continue; }
                long len = h.getContentLengthLong();
                InputStream in = h.getInputStream();
                byte[] d = readAll(in, MAX_FULL);
                in.close();   // نرجع الاتصال للمجموعة (keep-alive) بدل ما نفتح اتصال جديد كل مرة
                if (len >= 0 && d.length < len) { h.disconnect(); continue; }
                return new Object[]{d, h.getURL().toString()};
            } catch (IOException e) {
                if (h != null) h.disconnect();   // نعيد المحاولة باتصال جديد
            }
        }
        return null;
    }

    private static final Pattern BW = Pattern.compile("BANDWIDTH=(\\d+)");
    private static final Pattern FR = Pattern.compile("FRAME-RATE=([\\d.]+)");
    private static final Pattern KEY = Pattern.compile("#EXT-X-KEY:(?![^\\n]*METHOD=NONE)");
    private static final Pattern ALT_AUDIO = Pattern.compile("#EXT-X-MEDIA:[^\\n]*TYPE=AUDIO[^\\n]*URI=");

    /** يحوّل HLS إلى بث TS واحد مستمر (نفس hadi_tv.py). */
    private void restream(OutputStream out, String url) throws IOException {
        Object[] r = fetch(url, 3);
        if (r == null) { send(out, 502, "text/plain", "playlist error".getBytes(), null); return; }
        String text = new String((byte[]) r[0], StandardCharsets.UTF_8), fin = (String) r[1];
        if (text.contains("#EXT-X-STREAM-INF")) {
            if (ALT_AUDIO.matcher(text).find()) { send(out, 415, "text/plain", "alt audio".getBytes(), null); return; }
            String best = null; long bw = -1, cur = 0; boolean nxt = false;
            for (String line : text.split("\r?\n")) {
                String s = line.trim();
                if (s.startsWith("#EXT-X-STREAM-INF")) {
                    Matcher m = BW.matcher(s); cur = m.find() ? Long.parseLong(m.group(1)) : 0; nxt = true;
                    Matcher f = FR.matcher(s);
                    if (f.find() && Double.parseDouble(f.group(1)) >= 48) cur = (long) (cur * 1.4);   // نفضّل 50/60 فريم
                }
                else if (nxt && !s.isEmpty() && !s.startsWith("#")) { if (cur > bw) { best = resolve(fin, s); bw = cur; } nxt = false; }
            }
            if (best == null) { send(out, 502, "text/plain", "no variant".getBytes(), null); return; }
            url = best;
            r = fetch(url, 3);
            if (r == null) { send(out, 502, "text/plain", "variant error".getBytes(), null); return; }
            text = new String((byte[]) r[0], StandardCharsets.UTF_8); fin = (String) r[1];
        }
        if (text.contains("#EXT-X-MAP") || KEY.matcher(text).find()) { send(out, 415, "text/plain", "fmp4 or encrypted".getBytes(), null); return; }

        out.write("HTTP/1.0 200 OK\r\nContent-Type: video/mp2t\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.UTF_8));
        out.flush();
        long nextSeq = -1, idleSince = System.currentTimeMillis();
        boolean first = true;
        while (true) {
            long seq0 = 0; double target = 6; boolean ended = text.contains("#EXT-X-ENDLIST");
            java.util.List<String> segs = new java.util.ArrayList<>();
            for (String line : text.split("\r?\n")) {
                String s = line.trim();
                if (s.startsWith("#EXT-X-MEDIA-SEQUENCE:")) { try { seq0 = Long.parseLong(s.substring(22).replaceAll("\\D", "")); } catch (Exception ignored) { } }
                else if (s.startsWith("#EXT-X-TARGETDURATION:")) { try { target = Double.parseDouble(s.substring(22).trim()); } catch (Exception ignored) { } }
                else if (!s.isEmpty() && !s.startsWith("#")) segs.add(resolve(fin, s));
            }
            if (first) { nextSeq = ended ? seq0 : seq0 + Math.max(0, segs.size() - 3); first = false; }
            if (nextSeq < seq0) nextSeq = seq0 + Math.max(0, segs.size() - 3);
            boolean wrote = false;
            for (int i = 0; i < segs.size(); i++) {
                if (seq0 + i < nextSeq) continue;
                Object[] seg = fetch(segs.get(i), 3);
                nextSeq = seq0 + i + 1;
                if (seg == null) continue;              // جزء خربان: نتخطاه
                out.write((byte[]) seg[0]);             // لو المشغل سكّر يطلع IOException وينتهي
                out.flush();
                wrote = true;
            }
            if (ended && nextSeq >= seq0 + segs.size()) return;
            if (wrote) idleSince = System.currentTimeMillis();
            else if (System.currentTimeMillis() - idleSince > Math.max(30000, (long) (target * 6000))) return;
            try { Thread.sleep((long) (Math.max(0.5, Math.min(target / 2, 3)) * 1000)); } catch (InterruptedException e) { return; }
            Object[] pl = fetch(url, 4);
            if (pl != null) { text = new String((byte[]) pl[0], StandardCharsets.UTF_8); fin = (String) pl[1]; }
        }
    }

    static String proxify(String u) {
        try { return "/p?u=" + URLEncoder.encode(u, "UTF-8").replace("+", "%20"); }
        catch (Exception e) { return u; }
    }

    static String resolve(String base, String ref) {
        try { return new URL(new URL(base), ref.replace(" ", "%20")).toString(); }
        catch (Exception e) {
            try { return URI.create(base).resolve(ref).toString(); } catch (Exception e2) { return ref; }
        }
    }

    static String rewriteHls(String text, String base) {
        StringBuilder out = new StringBuilder();
        for (String raw : text.split("\r?\n")) {
            String s = raw.trim();
            if (s.isEmpty()) continue;
            if (s.startsWith("#")) {
                if (s.contains("URI=\"")) {
                    Matcher m = URI_ATTR.matcher(s);
                    StringBuffer sb = new StringBuffer();
                    while (m.find()) m.appendReplacement(sb, Matcher.quoteReplacement("URI=\"" + proxify(resolve(base, m.group(1))) + "\""));
                    m.appendTail(sb);
                    s = sb.toString();
                }
                out.append(s);
            } else {
                out.append(proxify(resolve(base, s)));
            }
            out.append('\n');
        }
        return out.toString();
    }

    private static byte[] readAll(InputStream in, int max) throws IOException {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[64 * 1024];
        int n;
        while ((n = in.read(buf)) != -1) {
            bo.write(buf, 0, n);
            if (bo.size() > max) throw new IOException("too big");
        }
        return bo.toByteArray();
    }

    private static void send(OutputStream out, int code, String ctype, byte[] data, Map<String, String> extra) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.0 ").append(code).append(code < 300 ? " OK" : " ERR").append("\r\n");
        sb.append("Content-Type: ").append(ctype).append("\r\n");
        sb.append("Content-Length: ").append(data.length).append("\r\n");
        if (extra != null) for (Map.Entry<String, String> e : extra.entrySet()) sb.append(e.getKey()).append(": ").append(e.getValue()).append("\r\n");
        sb.append("Cache-Control: no-store\r\nConnection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        out.write(data);
        out.flush();
    }
}
