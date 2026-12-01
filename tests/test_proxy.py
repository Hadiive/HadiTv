#!/usr/bin/env python3
"""اختبارات السيرفر المحلي (التمرير، إعادة المحاولة، الأمان)."""
import http.server
import os
import sys
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import hadi_tv  # noqa: E402

APP = os.environ.get("APP", "http://127.0.0.1:8765")
FS = "http://127.0.0.1:9100"
hits = {"n": 0}


class Up(http.server.BaseHTTPRequestHandler):
    """سيرفر صغير بحالات خاصة."""
    def log_message(self, *a):
        pass

    def do_GET(self):
        p = self.path
        if p.startswith("/fail2"):            # يفشل مرتين بعدين ينجح
            hits["n"] += 1
            if hits["n"] % 3 != 0:
                self.send_response(500); self.end_headers(); return
            body = b"finally"
        elif p.startswith("/trunc"):          # أول مرتين ينقطع بالنص
            hits["n"] += 1
            full = b"T" * 200000
            self.send_response(200); self.send_header("Content-Type", "video/mp2t"); self.send_header("Content-Length", str(len(full))); self.end_headers()
            self.wfile.write(full if hits["n"] >= 3 else full[:50000]); self.wfile.flush()
            if hits["n"] < 3:
                self.connection.shutdown(2)
            return
        elif p.startswith("/notfound"):
            hits["n"] += 1
            self.send_response(404); self.end_headers(); return
        elif p.startswith("/redir"):
            self.send_response(302); self.send_header("Location", "/sub/dir/pl.m3u8"); self.end_headers(); return
        elif p.startswith("/sub/dir/pl.m3u8"):
            body = ("#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin?a=1&b=2\"\n"
                    "#EXT-X-MAP:URI=\"../init.mp4\"\n#EXTINF:2,\nseg 1.ts?tok=x/y\n#EXTINF:2,\n/abs/seg2.ts\n#EXTINF:2,\nhttps://cdn.example.com/s3.ts\n").encode()
            self.send_response(200); self.send_header("Content-Type", "text/plain"); self.end_headers(); self.wfile.write(body); return
        elif p.startswith("/master"):
            body = b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nlow/index.m3u8\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",URI=\"audio/ar.m3u8\"\n"
            self.send_response(200); self.send_header("Content-Type", "application/x-mpegURL"); self.end_headers(); self.wfile.write(body); return
        elif p.startswith("/frmaster"):         # 1080p30 مقابل 720p50
            body = ("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=30\n" + FS + "/live/frtest/ok/S/index.m3u8\n"
                    "#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1280x720,FRAME-RATE=50\n" + FS + "/live/frtest/ok/C/index.m3u8\n").encode()
            self.send_response(200); self.send_header("Content-Type", "application/vnd.apple.mpegurl"); self.end_headers(); self.wfile.write(body); return
        elif p.startswith("/chanlist"):
            body = '#EXTM3U\n#EXTINF:-1 group-title="A",Ch, One\nhttp://x/1.ts\n'.encode()
            self.send_response(200); self.send_header("Content-Type", "audio/x-mpegurl"); self.end_headers(); self.wfile.write(body); return
        elif p.startswith("/range"):
            rng = self.headers.get("Range", "none")
            body = rng.encode()
            self.send_response(206 if rng != "none" else 200); self.send_header("Content-Range", "bytes 0-3/100"); self.end_headers(); self.wfile.write(body); return
        elif p.startswith("/big"):
            body = b"x" * (3 * 1024 * 1024)
            self.send_response(200); self.send_header("Content-Type", "video/mp2t"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body); return
        else:
            self.send_response(404); self.end_headers(); return
        self.send_response(200); self.send_header("Content-Type", "text/plain"); self.end_headers(); self.wfile.write(body)


def get(url, headers=None):
    req = urllib.request.Request(url, headers=headers or {})
    try:
        r = urllib.request.urlopen(req, timeout=40)
        return r.status, r.read(), r.headers
    except urllib.error.HTTPError as e:
        return e.code, e.read(), e.headers


def P(u, kind="p"):
    return f"{APP}/{kind}?u=" + urllib.parse.quote(u, safe="")


class ProxyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.up = http.server.ThreadingHTTPServer(("127.0.0.1", 9200), Up)
        threading.Thread(target=cls.up.serve_forever, daemon=True).start()

    def test_rewrite_media_playlist(self):
        code, body, h = get(P("http://127.0.0.1:9200/redir"))
        self.assertEqual(code, 200)
        t = body.decode()
        self.assertIn("mpegurl", h["Content-Type"])
        q = lambda u: "/p?u=" + urllib.parse.quote(u, safe="")
        self.assertIn('URI="' + q("http://127.0.0.1:9200/sub/dir/key.bin?a=1&b=2") + '"', t)       # مفتاح التشفير
        self.assertIn('URI="' + q("http://127.0.0.1:9200/sub/init.mp4") + '"', t)                  # ../
        self.assertIn(q("http://127.0.0.1:9200/sub/dir/seg%201.ts?tok=x/y"), t)                    # المسافة تنرمز
        self.assertIn(q("http://127.0.0.1:9200/abs/seg2.ts"), t)
        self.assertIn(q("https://cdn.example.com/s3.ts"), t)
        for line in t.splitlines():
            if line and not line.startswith("#"):
                self.assertTrue(line.startswith("/p?u="), line)

    def test_rewrite_master_playlist(self):
        code, body, _ = get(P("http://127.0.0.1:9200/master"))
        t = body.decode()
        self.assertIn("/p?u=" + urllib.parse.quote("http://127.0.0.1:9200/low/index.m3u8", safe=""), t)
        self.assertIn('URI="/p?u=' + urllib.parse.quote("http://127.0.0.1:9200/audio/ar.m3u8", safe=""), t)

    def test_channel_list_not_rewritten_via_raw(self):
        code, body, _ = get(P("http://127.0.0.1:9200/chanlist", "raw"))
        self.assertEqual(code, 200)
        self.assertIn(b"http://x/1.ts", body)

    def test_channel_list_not_rewritten_via_p(self):
        code, body, _ = get(P("http://127.0.0.1:9200/chanlist"))
        self.assertIn(b"http://x/1.ts", body)       # ما فيها #EXT-X- فما تنكتب

    def test_retry_on_500(self):
        hits["n"] = 0
        code, body, _ = get(P("http://127.0.0.1:9200/fail2", "raw"))
        self.assertEqual((code, body), (200, b"finally"))
        self.assertEqual(hits["n"], 3)

    def test_truncated_segment_refetched(self):
        hits["n"] = 0
        code, body, _ = get(P("http://127.0.0.1:9200/trunc"))
        self.assertEqual(code, 200)
        self.assertEqual(len(body), 200000)
        self.assertEqual(hits["n"], 3)

    def test_no_retry_on_404(self):
        hits["n"] = 0
        code, _, _ = get(P("http://127.0.0.1:9200/notfound", "raw"))
        self.assertEqual(code, 404)
        self.assertEqual(hits["n"], 1)

    def test_unreachable_host(self):
        t = time.time()
        code, _, _ = get(P("http://127.0.0.1:1/x"))
        self.assertEqual(code, 502)
        self.assertLess(time.time() - t, 10)

    def test_range_passthrough(self):
        code, body, h = get(P("http://127.0.0.1:9200/range"), {"Range": "bytes=0-3"})
        self.assertEqual(code, 206)
        self.assertEqual(body, b"bytes=0-3")
        self.assertEqual(h["Content-Range"], "bytes 0-3/100")

    def test_big_binary_intact(self):
        code, body, _ = get(P("http://127.0.0.1:9200/big"))
        self.assertEqual(len(body), 3 * 1024 * 1024)

    def test_bad_scheme_rejected(self):
        for u in ("file:///etc/passwd", "ftp://x", "", "javascript:alert(1)"):
            code, _, _ = get(P(u))
            self.assertEqual(code, 400, u)

    def test_path_traversal_blocked(self):
        for p in ("/../hadi_tv.py", "/..%2Fhadi_tv.py", "/%2e%2e/hadi_tv.py", "/web/../../etc/passwd"):
            code, body, _ = get(APP + p)
            self.assertEqual(code, 404, p)
            self.assertNotIn(b"import", body)

    @unittest.skipIf(os.environ.get("JAVA_SERVER"), "ملفات الواجهة داخل APK")
    def test_static_files(self):
        for f, ct in (("/", "text/html"), ("/app.js", "javascript"), ("/style.css", "text/css")):
            code, _, h = get(APP + f)
            self.assertEqual(code, 200, f)
            self.assertIn(ct, h["Content-Type"])

    def test_live_playlist_through_proxy(self):
        code, body, _ = get(P(FS + "/live/proxytest/ok/S/index.m3u8"))
        self.assertEqual(code, 200)
        segs = [l for l in body.decode().splitlines() if l.startswith("/p?u=")]
        self.assertGreaterEqual(len(segs), 5)
        code, data, _ = get(APP + segs[0])
        self.assertEqual(code, 200)
        self.assertEqual(data[0], 0x47)               # بداية TS صحيحة

    def test_flaky_segments_mostly_recovered(self):
        code, body, _ = get(P(FS + "/live/proxyflaky/flaky/S/index.m3u8"))
        segs = [l for l in body.decode().splitlines() if l.startswith("/p?u=")]
        ok = sum(1 for s in segs if get(APP + s)[0] == 200)
        self.assertGreaterEqual(ok / len(segs), 0.9, f"{ok}/{len(segs)}")

    def test_concurrent_load(self):
        code, body, _ = get(P(FS + "/live/proxyconc/ok/S/index.m3u8"))
        segs = [l for l in body.decode().splitlines() if l.startswith("/p?u=")] * 4
        res = []
        ths = [threading.Thread(target=lambda s=s: res.append(get(APP + s)[0])) for s in segs]
        [t.start() for t in ths]
        [t.join() for t in ths]
        self.assertEqual(res.count(200), len(segs))

    def test_restream_prefers_50fps(self):
        r = urllib.request.urlopen(f"{APP}/ts?u=" + urllib.parse.quote("http://127.0.0.1:9200/frmaster", safe=""), timeout=40)
        head = r.read(4096)
        r.close()
        def matches(ch):
            d = f"/tmp/media/{ch}"
            return any(open(os.path.join(d, f), "rb").read(4096) == head for f in os.listdir(d) if f.endswith(".ts"))
        self.assertTrue(matches("C"), "لازم يختار نسخة 50 فريم")
        self.assertFalse(matches("S"))

    def test_rewrite_function_edge_cases(self):
        out = hadi_tv.rewrite_hls("#EXTM3U\r\n\r\n#EXTINF:2,\r\na.ts\r\n", "http://h/x/y.m3u8")
        self.assertIn("/p?u=http%3A%2F%2Fh%2Fx%2Fa.ts", out)
        self.assertNotIn("\r", out)


if __name__ == "__main__":
    unittest.main(verbosity=2)
