#!/usr/bin/env python3
"""Generate Send King app icons (desktop + Android + iOS) from one vector-ish design.

Blue vertical gradient rounded square with the white crown mark used in the UI.
Requires Pillow (`pip install pillow`). Run from the repo root:
    python scripts/make_icons.py
"""
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

TOP = (47, 123, 246)      # #2f7bf6
BOTTOM = (21, 70, 184)    # #1546b8
WHITE = (255, 255, 255, 255)

# crown outline in a 24x24 viewBox (closed polyline)
CROWN = [(3.0, 7.5), (8.5, 11.5), (12.0, 5.0), (15.5, 11.5), (21.0, 7.5), (19.5, 16.5), (4.5, 16.5), (3.0, 7.5)]
CROWN_BASE = [(4.5, 16.5), (19.5, 16.5)]
CROWN_X0, CROWN_X1 = 3.0, 21.0
CROWN_Y0, CROWN_Y1 = 5.0, 16.5
CROWN_CX = (CROWN_X0 + CROWN_X1) / 2
CROWN_CY = (CROWN_Y0 + CROWN_Y1) / 2


def gradient(size):
    """Full-bleed vertical gradient."""
    img = Image.new('RGB', (size, size))
    px = img.load()
    for y in range(size):
        t = y / max(1, size - 1)
        # ease slightly so the lighter blue stays longer near the top (matches the CSS bubble)
        tt = t ** 0.85
        r = round(TOP[0] + (BOTTOM[0] - TOP[0]) * tt)
        g = round(TOP[1] + (BOTTOM[1] - TOP[1]) * tt)
        b = round(TOP[2] + (BOTTOM[2] - TOP[2]) * tt)
        for x in range(size):
            px[x, y] = (r, g, b)
    return img


def mask_for(size, shape):
    m = Image.new('L', (size, size), 0)
    d = ImageDraw.Draw(m)
    if shape == 'rounded':
        radius = round(size * 0.225)
        d.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    elif shape == 'circle':
        d.ellipse([0, 0, size - 1, size - 1], fill=255)
    else:  # square (iOS masks itself)
        d.rectangle([0, 0, size, size], fill=255)
    return m


def draw_crown(draw, size, content_ratio, stroke_units=1.9):
    """Draw the crown centered, content_ratio = crown width / canvas width."""
    span = CROWN_X1 - CROWN_X0
    scale = (size * content_ratio) / span
    stroke = max(1, round(stroke_units * scale))
    ox = size / 2 - CROWN_CX * scale
    oy = size / 2 - CROWN_CY * scale

    def pt(p):
        return (ox + p[0] * scale, oy + p[1] * scale)

    pts = [pt(p) for p in CROWN]
    draw.line(pts, fill=WHITE, width=stroke, joint='curve')
    r = stroke / 2
    for x, y in pts:
        draw.ellipse([x - r, y - r, x + r, y + r], fill=WHITE)


def make_icon(size, shape='rounded', content_ratio=0.56, transparent_bg=False, stroke_units=1.9):
    """App icon: gradient background + crown."""
    ss = 4 if size <= 256 else 2  # supersample
    big = size * ss
    canvas = Image.new('RGBA', (big, big), (0, 0, 0, 0))
    if not transparent_bg:
        g = gradient(big).convert('RGBA')
        g.putalpha(mask_for(big, shape))
        canvas = g
    d = ImageDraw.Draw(canvas)
    draw_crown(d, big, content_ratio, stroke_units)
    return canvas.resize((size, size), Image.LANCZOS)


def save_png(img, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path, 'PNG', optimize=True)


def main():
    # ---- desktop (electron-builder) ----
    icon_1024 = make_icon(1024, shape='square', content_ratio=0.56, stroke_units=1.9)
    save_png(icon_1024, os.path.join(ROOT, 'build', 'icon.png'))
    ico_base = make_icon(256, shape='rounded', content_ratio=0.58)
    ico_base.save(
        os.path.join(ROOT, 'build', 'icon.ico'),
        format='ICO',
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )

    # ---- android mipmaps ----
    res = os.path.join(ROOT, 'android', 'app', 'src', 'main', 'res')
    if os.path.isdir(res):
        legacy = {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}
        foreground = {'mdpi': 108, 'hdpi': 162, 'xhdpi': 216, 'xxhdpi': 324, 'xxxhdpi': 432}
        for dpi, s in legacy.items():
            save_png(make_icon(s, shape='rounded', content_ratio=0.58), os.path.join(res, f'mipmap-{dpi}', 'ic_launcher.png'))
            save_png(make_icon(s, shape='circle', content_ratio=0.54), os.path.join(res, f'mipmap-{dpi}', 'ic_launcher_round.png'))
        for dpi, s in foreground.items():
            # adaptive foreground: transparent canvas, crown inside the 66% safe zone
            save_png(make_icon(s, transparent_bg=True, content_ratio=0.46), os.path.join(res, f'mipmap-{dpi}', 'ic_launcher_foreground.png'))
        bg_xml = os.path.join(res, 'values', 'ic_launcher_background.xml')
        with open(bg_xml, 'w', encoding='utf-8') as f:
            f.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#1C5BE0</color>\n</resources>\n')
        print('android icons ->', res)

    # ---- iOS AppIcon ----
    ios_icon_dir = os.path.join(ROOT, 'ios', 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset')
    if os.path.isdir(ios_icon_dir):
        save_png(make_icon(1024, shape='square', content_ratio=0.56), os.path.join(ios_icon_dir, 'AppIcon-512@2x.png'))
        print('ios icon ->', ios_icon_dir)

    print('desktop icons ->', os.path.join(ROOT, 'build'))


if __name__ == '__main__':
    main()