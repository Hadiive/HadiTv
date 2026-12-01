#!/usr/bin/env python3
"""سيرفر IPTV وهمي للاختبار — يحاكي بث مباشر مع أعطال متعمدة.

/live/<sess>/<mode>/<ch>/index.m3u8   قائمة مباشرة (نافذة متحركة)
/live/<sess>/<mode>/<ch>/<n>.ts       الأجزاء
/tslive/<sess>/<mode>/<ch>            بث TS مستمر (مثل Xtream .ts)
/xtream/player_api.php                محاكاة Xtream (user=u pass=p)
/xtream/live/u/p/<id>.m3u8|.ts        روابط Xtream

الأعطال (mode):
 ok      طبيعي
 slow    كل جزء يتأخر 1.2ث
 flaky   35% من طلبات الأجزاء ترجع 500
 drop    25% من الأجزاء تنقطع بالنص
 outage  من ث20 إلى ث28 كل شي يرجع 503
 stall   بعد ث20 الأجزاء تعلق 60ث
 dead    كل شي 404
 nom3u8  ملفات m3u8 ترجع 404 (Xtream بدون HLS) و .ts يشتغل
"""
import os
import random
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

MEDIA = sys.argv[1] if len(sys.argv) > 1 else "/tmp/media"
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 9100
SEG = 2.0
PREROLL = 6
WINDOW = 30
sessions = {}
lock = threading.Lock()
stats = {"seg": 0, "fail500": 0, "drop": 0, "hang": 0}
XT_CH = {1: "S", 2: "B3", 3: "C", 4: "T", 5: "TB"}


def t0(sess):
    with lock:
        return sessions.setdefault(sess, time.time())


def count(ch):
    return len([f for f in os.listdir(os.path.join(MEDIA, ch)) if f.endswith(".ts")])


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def log_message(self, *a):
        pass

    def out(self, code, body=b"", ctype="text/plain", extra=None):
        try:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)
        except OSError:
            pass

    def do_GET(self):
        u = urlparse(self.path)
        p = u.path
        if p == "/stats":
            return self.out(200, repr(stats).encode())
        if p.startswith("/xtream/") or p.startswith("/xtream2/"):
            return self.xtream(u)
        m = re.match(r"^/live/([^/]+)/([^/]+)/([^/]+)/(index\.m3u8|(\d+)\.ts)$", p)
        if m:
            sess, mode, ch, what, n = m.groups()
            return self.live(sess, mode, ch, what, n)
        m = re.match(r"^/tslive/([^/]+)/([^/]+)/([^/]+)$", p)
        if m:
            return self.tslive(*m.groups())
        if p.startswith("/static/"):
            f = os.path.join(MEDIA, p[len("/static/"):])
            if os.path.isfile(f):
                with open(f, "rb") as fh:
                    return self.out(200, fh.read(), "application/octet-stream")
        self.out(404, b"nf")

    def elapsed(self, sess):
        return time.time() - t0(sess)

    def live(self, sess, mode, ch, what, n):
        el = self.elapsed(sess)
        if mode == "dead":
            return self.out(404, b"dead")
        if mode == "outage" and 20 <= el < 28:
            return self.out(503, b"outage")
        if not os.path.isdir(os.path.join(MEDIA, ch)):
            return self.out(404, b"no channel")
        total = count(ch)
        if what == "index.m3u8":
            if mode == "nom3u8":
                return self.out(404, b"no hls")
            edge = min(total - 1, int(el / SEG) + PREROLL)
            start = max(0, edge - WINDOW)
            lines = ["#EXTM3U", "#EXT-X-VERSION:3", f"#EXT-X-TARGETDURATION:{int(SEG)}", f"#EXT-X-MEDIA-SEQUENCE:{start}"]
            for i in range(start, edge + 1):
                lines += [f"#EXTINF:{SEG:.3f},", f"{i}.ts"]   # روابط نسبية (يختبر إعادة الكتابة)
            return self.out(200, ("\n".join(lines) + "\n").encode(), "application/vnd.apple.mpegurl")
        i = int(n)
        f = os.path.join(MEDIA, ch, f"{i}.ts")
        if not os.path.isfile(f):
            return self.out(404, b"no seg")
        stats["seg"] += 1
        with open(f, "rb") as fh:
            data = fh.read()
        if mode == "slow":
            time.sleep(1.2)
        if mode == "flaky" and random.random() < 0.35:
            stats["fail500"] += 1
            return self.out(500, b"flaky")
        if mode == "stall" and el > 20:
            stats["hang"] += 1
            time.sleep(60)
            return self.out(504, b"timeout")
        if mode == "drop" and random.random() < 0.25:
            stats["drop"] += 1
            try:
                self.send_response(200)
                self.send_header("Content-Type", "video/mp2t")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data[: len(data) // 2])
                self.wfile.flush()
                self.connection.shutdown(2)
            except OSError:
                pass
            return
        self.out(200, data, "video/mp2t")

    def tslive(self, sess, mode, ch):
        if mode == "dead":
            return self.out(404, b"dead")
        total = count(ch)
        el = self.elapsed(sess)
        i = max(0, int(el / SEG) + PREROLL - 3)
        try:
            self.send_response(200)
            self.send_header("Content-Type", "video/mp2t")
            self.end_headers()
            start_wall = time.time()
            sent = 0
            while i < total:
                if mode == "stall" and self.elapsed(sess) > 20:
                    time.sleep(60)
                    return
                with open(os.path.join(MEDIA, ch, f"{i}.ts"), "rb") as fh:
                    self.wfile.write(fh.read())
                self.wfile.flush()
                i += 1
                sent += 1
                ahead = sent * SEG - (time.time() - start_wall)
                if ahead > 3 * SEG:            # نرسل بسرعة الوقت الحقيقي بعد 3 أجزاء
                    time.sleep(ahead - 3 * SEG)
        except OSError:
            pass

    def xtream(self, u):
        q = parse_qs(u.query)
        p = u.path
        if p == "/xtream/player_api.php":
            if q.get("username", [""])[0] not in ("u", "u2") or q.get("password", [""])[0] != "p":
                return self.out(200, b'{"user_info":{"auth":0}}', "application/json")
            act = q.get("action", [""])[0]
            import json
            if act == "get_vod_categories":
                return self.out(200, b'[{"category_id":"7","category_name":"Action Movies"}]', "application/json")
            if act == "get_vod_streams":
                return self.out(200, json.dumps([{"stream_id": 201, "name": "Test Movie", "stream_icon": "", "category_id": "7", "container_extension": "mp4"},
                                                   {"stream_id": 202, "name": "Night Movie", "stream_icon": "", "category_id": "7", "container_extension": "mp4"},
                                                   {"stream_id": 999, "name": "Big Movie", "stream_icon": "", "category_id": "7", "container_extension": "mp4"}]).encode(), "application/json")
            if act == "get_vod_info":
                vid = q.get("vod_id", [""])[0]
                info = {"genre": "Drama", "mpaa_rating": "R"} if vid == "202" else {"genre": "Action", "mpaa_rating": "PG-13"}
                return self.out(200, json.dumps({"info": info, "movie_data": {"stream_id": int(vid or 0)}}).encode(), "application/json")
            if act == "get_series_categories":
                return self.out(200, b'[{"category_id":"9","category_name":"Drama"},{"category_id":"10","category_name":"+18 Series"}]', "application/json")
            if act == "get_series":
                return self.out(200, json.dumps([{"series_id": 301, "name": "Test Series", "cover": "", "category_id": "9"}, {"series_id": 302, "name": "Hot Show", "cover": "", "category_id": "10"}]).encode(), "application/json")
            if act == "get_series_info":
                eps = {"1": [{"id": "401", "episode_num": 1, "title": "Test Series (2024) - S01E01 - Pilot", "container_extension": "mp4", "info": {"duration_secs": 90, "duration": "00:01:30"}},
                             {"id": "402", "episode_num": 2, "title": "Test Series (2024) - S01E02", "container_extension": "mp4"}],
                       "2": [{"id": "403", "episode_num": 1, "title": "S2", "container_extension": "mp4"}]}
                return self.out(200, json.dumps({"info": {"name": "Test Series"}, "episodes": eps}).encode(), "application/json")
            if act == "get_live_categories":
                return self.out(200, b'[{"category_id":"1","category_name":"Sports"},{"category_id":"2","category_name":"Tones"}]', "application/json")
            if act == "get_live_streams":
                import json
                arr = [{"stream_id": k, "name": f"XT {v}", "stream_icon": "", "category_id": "2" if v.startswith("T") else "1"} for k, v in XT_CH.items()]
                return self.out(200, json.dumps(arr).encode(), "application/json")
            return self.out(200, b'{"user_info":{"auth":1,"status":"Active"},"server_info":{}}', "application/json")
        if p in ("/xtream/get.php", "/xtream2/get.php"):
            if q.get("username", [""])[0] not in ("u", "u2") or q.get("password", [""])[0] != "p":
                return self.out(401, b"bad")
            base = "http://127.0.0.1:%d/xtream" % PORT
            lines = ["#EXTM3U"] + [f'#EXTINF:-1 tvg-name="XT {v}" group-title="M3U",XT {v}\n{base}/live/u/p/{k}.m3u8' for k, v in XT_CH.items()]
            lines.append(f'#EXTINF:-1 group-title="VOD",Some Movie\n{base}/movie/u/p/99.mp4')
            return self.out(200, "\n".join(lines).encode(), "audio/x-mpegurl")
        mm = re.match(r"^/xtream/(movie|series)/u/p/(\d+)\.mp4$", p)
        if mm:
            f = os.path.join(MEDIA, f"ep{mm.group(2)}.mp4")
            data = open(f if os.path.exists(f) else os.path.join(MEDIA, "movie.mp4"), "rb").read()
            rng = self.headers.get("Range")
            if rng:
                a, _, z = rng.replace("bytes=", "").partition("-")
                a = int(a or 0); z = int(z) if z else len(data) - 1
                return self.out(206, data[a:z + 1], "video/mp4", {"Content-Range": f"bytes {a}-{z}/{len(data)}", "Accept-Ranges": "bytes"})
            return self.out(200, data, "video/mp4", {"Accept-Ranges": "bytes"})
        m = re.match(r"^/xtream/live/(u|u2)/p/(\d+)\.(m3u8|ts)$", p)
        if m:
            user, sid, ext = m.groups()
            ch = XT_CH.get(int(sid))
            mode = "nom3u8" if user == "u2" else "ok"
            if not ch:
                return self.out(404)
            if ext == "m3u8":
                return self.out(302, b"", extra={"Location": f"/live/xt{user}{int(time.time() // 120)}/{mode}/{ch}/index.m3u8"})
            return self.out(302, b"", extra={"Location": f"/tslive/xt{user}{int(time.time() // 120)}/{mode}/{ch}"})
        self.out(404)


if __name__ == "__main__":
    s = ThreadingHTTPServer(("127.0.0.1", PORT), H)
    s.daemon_threads = True
    print("fault server on", PORT, flush=True)
    s.serve_forever()
