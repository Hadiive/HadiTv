#!/usr/bin/env python3
"""يولد قنوات اختبار (HLS segments) بصوت ملعب صناعي.

S      : المباراة الأساسية — جمهور ستيريو + معلق بالوسط + هدف عند 40ث + استراحة (أستوديو مونو) 130→210ث
B<d>   : نفس الجمهور متأخر d ثانية + معلق مختلف (للمزامنة)
C      : مباراة ثانية (جمهور مختلف)
M, MB2 : نسخة مونو + نسخة مونو متأخرة 2ث
T, TB  : نغمات: معلق T = 1000Hz ، معلق TB = 1500Hz (لاختبار فصل/تبديل المعلق)
"""
import os
import subprocess
import sys

import numpy as np

OUT = sys.argv[1] if len(sys.argv) > 1 else "media"
SR = 48000
T = 300
PAD = 20
rng = np.random.default_rng(7)
n_full = SR * (T + 2 * PAD)


def crowd_track(seed):
    r = np.random.default_rng(seed)
    n = n_full
    base = np.stack([r.normal(0, .12, n), r.normal(0, .12, n)], 1)
    t = np.arange(n) / SR
    env = 1 + 0.45 * np.sin(t * 0.7 + seed) + 0.25 * np.sin(t * 2.3 + seed * 2)
    # هتافات عشوائية قصيرة
    for _ in range(40):
        s = r.integers(0, n - SR * 2)
        L = int(SR * r.uniform(0.6, 1.6))
        env[s:s + L] *= 1 + 0.6 * np.hanning(L)
    return base * env[:, None]


def chirp(seed, n):
    r = np.random.default_rng(seed)
    t = np.arange(n) / SR
    f = 160 + 70 * np.sin(t * r.uniform(1, 3)) + 30 * np.sin(t * r.uniform(4, 7))
    gate = (r.random(n // SR + 2).repeat(SR)[:n] > .3)
    return 0.3 * np.sin(2 * np.pi * np.cumsum(f) / SR) * gate


def tone(freq, n):
    t = np.arange(n) / SR
    return 0.25 * np.sin(2 * np.pi * freq * t)


def sl(x, d):
    """مقطع الطول T يبدأ من PAD-d (يعني المحتوى متأخر d ثانية)."""
    s = int((PAD - d) * SR)
    return x[s:s + SR * T]


def encode(name, audio, color):
    d = os.path.join(OUT, name)
    os.makedirs(d, exist_ok=True)
    raw = os.path.join(OUT, name + ".raw")
    np.clip(audio, -1, 1).astype(np.float32).tofile(raw)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "f32le", "-ar", str(SR), "-ac", "2", "-i", raw,
                    "-f", "lavfi", "-i", f"color=c={color}:size=320x180:rate=25",
                    "-t", str(T), "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency", "-g", "50", "-keyint_min", "50",
                    "-c:a", "aac", "-b:a", "128k", "-shortest",
                    "-f", "hls", "-hls_time", "2", "-hls_list_size", "0", "-hls_playlist_type", "vod",
                    "-hls_segment_filename", os.path.join(d, "%d.ts"), os.path.join(d, "vod.m3u8")], check=True)
    os.remove(raw)
    print("ok", name)


def main():
    os.makedirs(OUT, exist_ok=True)
    crowd = crowd_track(1)
    n = SR * T
    # المباراة الأساسية
    S = sl(crowd, 0).copy()
    S[int(40 * SR):int(44 * SR)] *= 3.5                    # هدف
    S += chirp(2, n)[:, None]
    studio = (0.3 * np.sin(2 * np.pi * np.cumsum(140 + 40 * np.sin(np.arange(n) / SR * 1.3)) / SR))
    S[int(130 * SR):int(210 * SR)] = studio[int(130 * SR):int(210 * SR), None] * np.ones((1, 2))
    encode("S", S, "darkgreen")

    for d, col in [(0.4, "navy"), (3, "maroon"), (12, "purple"), (-2, "teal"), (-8, "olive")]:
        x = sl(crowd, d) + chirp(int(100 + d * 10), n)[:, None]
        encode("B" + str(d).replace("-", "m").replace(".", "p"), x, col)

    C = crowd_track(9)[PAD * SR:PAD * SR + n] + chirp(5, n)[:, None]
    encode("C", C, "gray")

    mono = sl(crowd, 0).mean(1) + chirp(2, n)
    encode("M", np.stack([mono, mono], 1), "brown")
    mono2 = sl(crowd, 2).mean(1) + chirp(3, n)
    encode("MB2", np.stack([mono2, mono2], 1), "sienna")

    encode("T", sl(crowd, 0) + tone(1000, n)[:, None], "black")
    encode("TB", sl(crowd, 0) + tone(1500, n)[:, None], "darkblue")


if __name__ == "__main__":
    main()
