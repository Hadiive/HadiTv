#!/usr/bin/env python3
"""
Hadi TV — سيرفر محلي يشغّل الواجهة ويمرر البث.

ليش فيه سيرفر؟ المتصفح يمنع أي صفحة تتحكم بصوت بث جاي من سيرفر ثاني،
فالسيرفر المحلي يمرر البث عشان ميزات الصوت والمزامنة تشتغل.

التشغيل:            python hadi_tv.py
للتلفزيون بالشبكة:   python hadi_tv.py --lan
"""
import argparse
import mimetypes
import os
import re
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(HERE, "web")
UA = "VLC/3.0.20 LibVLC/3.0.20"
CHUNK = 64 * 1024
URI_ATTR = re.compile(r'URI="([^"]+)"')
LIBS = {
    "hls.min.js": "https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js",
    "mpegts.js": "https://cdn.jsdelivr.net/npm/mpegts.js@1.6.7/dist/mpegts.js",
    "mpegts-1.7.3.js": "https://cdn.jsdelivr.net/npm/mpegts.js@1.7.3/dist/mpegts.js",   # يدعم H.265 (4K)
}
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")


def proxify(u):
    return "/p?u=" + urllib.parse.quote(u.replace(" ", "%20"), safe="")


def rewrite_hls(text, base):
    """يعدل روابط ملف m3u8 عشان كل الأجزاء تمر من السيرفر المحلي."""
    out = []
    for line in text.splitlines():
        s = line.strip()
        if not s:
            continue
        if s.startswith("#"):
            if 'URI="' in s:
                s = URI_ATTR.sub(lambda m: 'URI="%s"' % proxify(urllib.parse.urljoin(base, m.group(1))), s)
            out.append(s)
        else:
            out.append(proxify(urllib.parse.urljoin(base, s)))
    return "\n".join(out) + "\n"


def open_upstream(url, range_header=None, attempts=3):
    """يفتح الرابط مع إعادة محاولة. يرجع (resp, None) أو (None, (code, msg))."""
    headers = {"User-Agent": UA, "Accept": "*/*", "Connection": "close"}
    if range_header:
        headers["Range"] = range_header
    err = (502, "upstream error")
    for attempt in range(attempts):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=15), None
        except urllib.error.HTTPError as e:
            err = (e.code, f"upstream {e.code}")
            if e.code < 500:
                break
        except Exception as e:  # timeout / reset / DNS
            err = (502, f"upstream error: {e}")
        if attempt < attempts - 1:
            time.sleep(0.4 * (attempt + 1))
    return None, err


class Handler(BaseHTTPRequestHandler):
    server_version = "HadiTV"
    protocol_version = "HTTP/1.0"

    def log_message(self, fmt, *args):
        pass

    def send_bytes(self, code, data, ctype, extra=None):
        try:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if path in ("/p", "/raw", "/ts"):
            url = (urllib.parse.parse_qs(parsed.query).get("u") or [""])[0]
            if not url.lower().startswith(("http://", "https://")):
                return self.send_bytes(400, b"bad url", "text/plain")
            if path == "/ts":
                return self.restream(url)
            return self.relay(url, rewrite=(path == "/p"))
        return self.static(path)

    # ------------------------------------------------------------------
    def fetch_bytes(self, url, attempts=3):
        """يحمل ملف كامل مع إعادة المحاولة لو فشل أو انقطع. يرجع (bytes, final_url) أو (None, None)."""
        for _ in range(attempts):
            resp, err = open_upstream(url, attempts=2)
            if resp is None:
                if err[0] < 500 and err[0] != 502:
                    return None, None
                continue
            with resp:
                try:
                    data = resp.read()
                    length = resp.headers.get("Content-Length")
                    if length and len(data) < int(length):
                        continue
                    return data, resp.geturl()
                except Exception:
                    continue
        return None, None

    def restream(self, url):
        """يحوّل بث HLS (قائمة + أجزاء) إلى بث TS واحد مستمر.
        السيرفر يتكفل بالتحميل وإعادة المحاولة، والمشغل يشوف بث واحد ثابت."""
        data, final = self.fetch_bytes(url)
        if data is None:
            return self.send_bytes(502, b"playlist error", "text/plain")
        text = data.decode("utf-8", "replace")
        if "#EXT-X-STREAM-INF" in text:                          # قائمة رئيسية → نختار أعلى جودة
            if re.search(r'#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*URI=', text):
                return self.send_bytes(415, b"alt audio", "text/plain")   # مسارات صوت منفصلة → hls.js
            best, bw, nxt = None, -1, False
            for line in text.splitlines():
                s = line.strip()
                if s.startswith("#EXT-X-STREAM-INF"):
                    m = re.search(r"BANDWIDTH=(\d+)", s)
                    fr = re.search(r"FRAME-RATE=([\d.]+)", s)
                    # نفضّل 50/60 فريم (حركة أنعم وقت المباريات)
                    cur_bw, nxt = (int(m.group(1)) if m else 0) * (1.4 if fr and float(fr.group(1)) >= 48 else 1), True
                elif nxt and s and not s.startswith("#"):
                    if cur_bw > bw:
                        best, bw = urllib.parse.urljoin(final, s), cur_bw
                    nxt = False
            if not best:
                return self.send_bytes(502, b"no variant", "text/plain")
            url = best
            data, final = self.fetch_bytes(url)
            if data is None:
                return self.send_bytes(502, b"variant error", "text/plain")
            text = data.decode("utf-8", "replace")
        if "#EXT-X-MAP" in text or re.search(r"#EXT-X-KEY:(?![^\n]*METHOD=NONE)", text):
            return self.send_bytes(415, b"fmp4 or encrypted", "text/plain")

        try:
            self.send_response(200)
            self.send_header("Content-Type", "video/mp2t")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
        except OSError:
            return
        next_seq, first, idle_since = None, True, time.time()
        while True:
            seq0, segs, target, ended = 0, [], 6.0, "#EXT-X-ENDLIST" in text
            for line in text.splitlines():
                s = line.strip()
                if s.startswith("#EXT-X-MEDIA-SEQUENCE:"):
                    seq0 = int(re.sub(r"\D", "", s.split(":", 1)[1]) or 0)
                elif s.startswith("#EXT-X-TARGETDURATION:"):
                    try:
                        target = float(s.split(":", 1)[1])
                    except ValueError:
                        pass
                elif s and not s.startswith("#"):
                    segs.append(urllib.parse.urljoin(final, s))
            if first:                       # نبدأ قبل النهاية بثلاث أجزاء (مثل المشغلات)
                next_seq = seq0 if ended else seq0 + max(0, len(segs) - 3)
                first = False
            if next_seq < seq0:            # تأخرنا أكثر من نافذة القائمة → نقفز
                next_seq = seq0 + max(0, len(segs) - 3)
            wrote = False
            for i, seg in enumerate(segs):
                if seq0 + i < next_seq:
                    continue
                chunk, _ = self.fetch_bytes(seg)
                next_seq = seq0 + i + 1
                if chunk is None:
                    continue                  # جزء خربان: نتخطاه بدل ما نوقف البث
                try:
                    self.wfile.write(chunk)
                    self.wfile.flush()
                except OSError:
                    return                    # المشغل سكّر
                wrote = True
            if ended and next_seq >= seq0 + len(segs):
                return
            if wrote:
                idle_since = time.time()
            elif time.time() - idle_since > max(30, target * 6):
                return                        # المصدر وقف — المشغل بيعيد الاتصال
            time.sleep(max(0.5, min(target / 2, 3)))
            data, f2 = self.fetch_bytes(url, attempts=4)
            if data is not None:
                text, final = data.decode("utf-8", "replace"), f2

    def static(self, path):
        if path == "/":
            path = "/index.html"
        full = os.path.normpath(os.path.join(WEB, path.lstrip("/")))
        if not full.startswith(WEB + os.sep) or not os.path.isfile(full):
            return self.send_bytes(404, b"not found", "text/plain")
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype.endswith("javascript"):
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            return self.send_bytes(200, f.read(), ctype)

    def relay(self, url, rewrite):
        rng = self.headers.get("Range")
        for attempt in range(3):
            resp, err = open_upstream(url, rng, attempts=4 if rewrite else 3)
            if resp is None:
                return self.send_bytes(err[0], err[1].encode(), "text/plain")
            with resp:
                final = resp.geturl()
                ctype = resp.headers.get("Content-Type", "application/octet-stream")
                length = resp.headers.get("Content-Length")
                is_list = ".m3u8" in final.lower().split("?")[0] or "mpegurl" in ctype.lower()
                try:
                    # ملف كامل بحجم معروف (جزء فيديو / قائمة): نقرأه كامل أول،
                    # ولو انقطع بالنص نعيد طلبه بدل ما نعطي المشغل جزء خربان
                    if (length and int(length) <= 40 * 1024 * 1024) or is_list:
                        try:
                            data = resp.read()
                        except Exception:
                            if attempt < 2:
                                time.sleep(0.3)
                                continue
                            return self.send_bytes(502, b"truncated", "text/plain")
                        if length and len(data) < int(length):
                            if attempt < 2:
                                continue
                            return self.send_bytes(502, b"truncated", "text/plain")
                        if rewrite and (is_list or data.lstrip().startswith(b"#EXTM3U")):
                            body = data.decode("utf-8", "replace")
                            if "#EXT-X-" in body:
                                body = rewrite_hls(body, final)
                            return self.send_bytes(200, body.encode("utf-8"), "application/vnd.apple.mpegurl")
                        extra = {h: resp.headers[h] for h in ("Content-Range", "Accept-Ranges") if resp.headers.get(h)}
                        return self.send_bytes(resp.status, data, ctype, extra)

                    # بث مستمر بدون حجم (TS مباشر) أو طلب Range: نمرره أول بأول
                    first = b""
                    if rewrite and "video" not in ctype.lower() and not rng:
                        first = resp.read1(CHUNK)
                        if first.lstrip().startswith(b"#EXTM3U"):
                            body = (first + resp.read(20 * 1024 * 1024)).decode("utf-8", "replace")
                            if "#EXT-X-" in body:
                                body = rewrite_hls(body, final)
                            return self.send_bytes(200, body.encode("utf-8"), "application/vnd.apple.mpegurl")
                    self.send_response(resp.status)
                    self.send_header("Content-Type", ctype)
                    for h in ("Content-Length", "Content-Range", "Accept-Ranges"):
                        if resp.headers.get(h):
                            self.send_header(h, resp.headers[h])
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    if first:
                        self.wfile.write(first)
                    while True:
                        chunk = resp.read1(CHUNK)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                    return
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, socket.timeout, OSError):
                    return


def fetch_libs():
    """يحمل مكتبات التشغيل مرة وحدة ويحفظها، عشان التطبيق يشتغل حتى لو الـ CDN تعطل."""
    os.makedirs(os.path.join(WEB, "lib"), exist_ok=True)
    for name, url in LIBS.items():
        dest = os.path.join(WEB, "lib", name)
        if os.path.exists(dest) and os.path.getsize(dest) > 50_000:
            continue
        try:
            data = urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=30).read()
            if len(data) > 50_000:
                with open(dest + ".tmp", "wb") as f:
                    f.write(data)
                os.replace(dest + ".tmp", dest)
        except Exception:
            pass  # الصفحة بتحملها من الـ CDN مباشرة


def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except OSError:
        return "IP-جهازك"


def main():
    ap = argparse.ArgumentParser(description="Hadi TV")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--lan", action="store_true", help="يسمح للتلفزيون بنفس الشبكة يفتحه")
    ap.add_argument("--no-browser", action="store_true")
    a = ap.parse_args()

    threading.Thread(target=fetch_libs, daemon=True).start()
    host = "0.0.0.0" if a.lan else "127.0.0.1"
    try:
        srv = ThreadingHTTPServer((host, a.port), Handler)
    except OSError:
        print(f"البورت {a.port} مستخدم — يمكن Hadi TV شغال من قبل. جرّب: python hadi_tv.py --port 8766")
        sys.exit(1)
    srv.daemon_threads = True
    url = f"http://localhost:{a.port}"
    print("=" * 50)
    print("  Hadi TV شغال")
    print(f"  افتح: {url}")
    if a.lan:
        print(f"  من التلفزيون (Downloader أو أي متصفح): http://{lan_ip()}:{a.port}/?tv=1")
    print("  للإيقاف: سكّر هالنافذة أو Ctrl + C")
    print("=" * 50)
    if not a.no_browser:
        webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        sys.exit(0)


if __name__ == "__main__":
    main()
