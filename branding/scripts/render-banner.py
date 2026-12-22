"""Renders the Showrun onboarding banner stills and the looping demo video.

Usage: python3 banner.py OUT_DIR FFMPEG
A blue agent cursor glides across a mock editor window, clicking cards,
while a REC pill counts up. Frames are SVG rendered with rsvg-convert.
"""
import math, os, subprocess, sys, tempfile

OUT, FFMPEG = sys.argv[1], sys.argv[2]
W, H, FPS, SECONDS = 1920, 1080, 30, 8

THEMES = {
    "dark": dict(bg0="#1C1C1E", bg1="#2A2C33", glow="#3967DF", win="#2A2A2C", bar="#333336",
                 card="#38383B", card2="#45454A", text="#F2F2F3", muted="#8E8E93"),
    "light": dict(bg0="#F7F8FA", bg1="#E6ECFA", glow="#5B8CFF", win="#FFFFFF", bar="#F1F2F4",
                  card="#F3F4F6", card2="#E5E7EB", text="#1F1F22", muted="#8E8E93"),
}
BLUE = "#3967DF"
REC_RED = "#E5484D"
# Window geometry.
WX, WY, WW, WH = 360, 170, 1200, 740
CARDS = [(WX + 300 + i % 3 * 290, WY + 150 + i // 3 * 250, 250, 200) for i in range(6)]
# Cursor stops: centre of cards in visiting order, then back to start.
STOPS = [(c[0] + c[2] / 2, c[1] + c[3] / 2) for c in (CARDS[0], CARDS[4], CARDS[2], CARDS[3])]
SEGMENT = SECONDS / len(STOPS)


def ease(t):
    return 4 * t ** 3 if t < 0.5 else 1 - (-2 * t + 2) ** 3 / 2


def cursor_at(time):
    index = int(time // SEGMENT) % len(STOPS)
    local = (time - index * SEGMENT) / SEGMENT
    a, b = STOPS[index], STOPS[(index + 1) % len(STOPS)]
    move = ease(min(1, local / 0.55))  # glide, then dwell and click
    x = a[0] + (b[0] - a[0]) * move
    # A gentle arc, as a hand would move.
    y = a[1] + (b[1] - a[1]) * move - math.sin(move * math.pi) * 60
    click = (local - 0.62) / 0.3 if local > 0.62 else None
    return x, y, (index + 1) % len(STOPS), click


def frame(theme, time):
    t = THEMES[theme]
    x, y, target, click = cursor_at(time)
    active = CARDS.index(next(c for c in CARDS if (c[0] + c[2] / 2, c[1] + c[3] / 2) == STOPS[target]))
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
        f'<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{t["bg0"]}"/>'
        f'<stop offset="1" stop-color="{t["bg1"]}"/></linearGradient>'
        f'<radialGradient id="glow" cx="0.5" cy="0.45" r="0.5"><stop offset="0" stop-color="{t["glow"]}" stop-opacity="0.35"/>'
        f'<stop offset="1" stop-color="{t["glow"]}" stop-opacity="0"/></radialGradient>'
        '<filter id="shadow" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="24" stdDeviation="30" flood-opacity="0.28"/></filter></defs>',
        f'<rect width="{W}" height="{H}" fill="url(#bg)"/><rect width="{W}" height="{H}" fill="url(#glow)"/>',
        f'<g filter="url(#shadow)"><rect x="{WX}" y="{WY}" width="{WW}" height="{WH}" rx="28" fill="{t["win"]}"/></g>',
        f'<rect x="{WX}" y="{WY}" width="{WW}" height="64" rx="28" fill="{t["bar"]}"/><rect x="{WX}" y="{WY + 36}" width="{WW}" height="28" fill="{t["bar"]}"/>',
    ]
    for i, colour in enumerate(("#FF5F57", "#FEBC2E", "#28C840")):
        parts.append(f'<circle cx="{WX + 36 + i * 28}" cy="{WY + 32}" r="8" fill="{colour}"/>')
    # Sidebar rows.
    for i in range(7):
        width = 170 if i % 3 else 130
        parts.append(f'<rect x="{WX + 40}" y="{WY + 110 + i * 70}" width="{width}" height="22" rx="11" fill="{t["card2"]}"/>')
    for i, (cx, cy, cw, ch) in enumerate(CARDS):
        is_active = i == active and click is not None
        fill = BLUE if is_active else t["card"]
        parts.append(f'<rect x="{cx}" y="{cy}" width="{cw}" height="{ch}" rx="20" fill="{fill}" fill-opacity="{0.9 if is_active else 1}"/>')
        bar = "#FFFFFF" if is_active else t["card2"]
        parts.append(f'<rect x="{cx + 24}" y="{cy + ch - 56}" width="{cw * 0.55:.0f}" height="16" rx="8" fill="{bar}"/>')
        parts.append(f'<rect x="{cx + 24}" y="{cy + ch - 30}" width="{cw * 0.35:.0f}" height="12" rx="6" fill="{bar}" fill-opacity="0.6"/>')
    # REC pill with a running timer.
    seconds = int(time)
    blink = 1 if (time * 2) % 2 < 1.4 else 0.35
    parts.append(f'<rect x="{WX + WW - 210}" y="{WY + 14}" width="176" height="36" rx="18" fill="{REC_RED}"/>')
    parts.append(f'<circle cx="{WX + WW - 186}" cy="{WY + 32}" r="7" fill="#FFFFFF" fill-opacity="{blink}"/>')
    parts.append(f'<text x="{WX + WW - 168}" y="{WY + 40}" font-family="Geist, Inter, sans-serif" font-size="22" font-weight="700" fill="#FFFFFF">REC 0:{seconds:02d}</text>')
    # Click ripple.
    if click is not None and click <= 1:
        radius = 18 + 46 * click
        parts.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{radius:.1f}" fill="none" stroke="{BLUE}" stroke-width="5" stroke-opacity="{1 - click:.2f}"/>')
    # The agent cursor, tip at (x, y).
    scale = 1.3
    parts.append(
        f'<g transform="translate({x - 24 * scale:.1f} {y - 15 * scale:.1f}) scale({scale})">'
        '<path d="M24 15 L79 50 L53 56.5 L39 82 Z" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="17" stroke-linejoin="round"/>'
        f'<path d="M24 15 L79 50 L53 56.5 L39 82 Z" fill="{BLUE}" stroke="{BLUE}" stroke-width="9" stroke-linejoin="round"/></g>'
    )
    parts.append("</svg>")
    return "".join(parts)


def render(svg, path):
    subprocess.run(["rsvg-convert", "-w", str(W), "-h", str(H), "-o", path], input=svg.encode(), check=True)


os.makedirs(OUT, exist_ok=True)
for theme in THEMES:
    render(frame(theme, 0.0), os.path.join(OUT, f"showrun-banner-{theme}.png"))
subprocess.run(["magick", os.path.join(OUT, "showrun-banner-light.png"), "-quality", "86", os.path.join(OUT, "showrun-demo.jpg")], check=True)
with tempfile.TemporaryDirectory() as frames:
    for n in range(FPS * SECONDS):
        render(frame("dark", n / FPS), os.path.join(frames, f"{n:04d}.png"))
    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", os.path.join(frames, "%04d.png"),
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "22", "-movflags", "+faststart", "-an",
                    os.path.join(OUT, "showrun-demo.mp4")], check=True)
print("done")
