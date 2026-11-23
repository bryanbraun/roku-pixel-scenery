#!/usr/bin/env python3
"""Generate placeholder PNGs for the hello-world screensaver.

Dependency-free (stdlib only) so it runs anywhere. Writes into app/images/:
  icon_fhd.png  540x405  (mm_icon_focus_fhd)
  icon_hd.png   290x218  (mm_icon_focus_hd)
  sun.png       240x240  (soft-edged sun with alpha, used by DuskScene)

Replace these with real artwork before submitting to the Streaming Store.
"""
import math
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "app" / "images"

SKY_TOP = (0x1B, 0x12, 0x3F)
SKY_BOTTOM = (0xF2, 0x8C, 0x5A)
HORIZON = (0x14, 0x0F, 0x2E)
SUN = (0xFF, 0xD2, 0x8A)


def write_png(path, width, height, pixel):
    """pixel(x, y) -> (r, g, b, a)"""
    rows = bytearray()
    for y in range(height):
        rows.append(0)  # filter type: none
        for x in range(width):
            rows.extend(pixel(x, y))

    def chunk(tag, data):
        body = tag + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(bytes(rows), 9))
    png += chunk(b"IEND", b"")
    path.write_bytes(png)
    print(f"wrote {path.relative_to(OUT.parent.parent)} ({width}x{height})")


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def sun_alpha(dx, dy, radius, edge):
    d = math.hypot(dx, dy)
    return max(0.0, min(1.0, (radius - d) / edge))


def icon(width, height):
    horizon_y = int(height * 0.74)
    cx, cy, r = width / 2, horizon_y - height * 0.04, height * 0.22

    def pixel(x, y):
        if y >= horizon_y:
            return (*HORIZON, 255)
        sky = lerp(SKY_TOP, SKY_BOTTOM, y / horizon_y)
        a = sun_alpha(x - cx, y - cy, r, 1.5)
        return (*lerp(sky, SUN, a), 255)

    return pixel


def sun(size):
    c, r = size / 2, size / 2 - 2

    def pixel(x, y):
        a = sun_alpha(x + 0.5 - c, y + 0.5 - c, r, 2.0)
        return (*SUN, round(a * 255))

    return pixel


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    write_png(OUT / "icon_fhd.png", 540, 405, icon(540, 405))
    write_png(OUT / "icon_hd.png", 290, 218, icon(290, 218))
    write_png(OUT / "sun.png", 240, 240, sun(240))
