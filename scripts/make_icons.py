#!/usr/bin/env python3
"""Generate Send King app icons and launch splashes from one vector-ish design.

Design: deep blue gradient tile, an orbit ring with a single satellite dot (the Send-圈),
a soft white badge disc, and a solid blue crown inside. No text, no transparency on iOS,
full-bleed artwork that stays legible down to 16 px.

Requires Pillow (`pip install pillow`). Run from the repo root:
    python scripts/make_icons.py
"""
import math
import os
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Palette
BG_TOP = (88, 171, 255)       # #58abff
BG_MID = (27, 99, 238)        # #1b63ee
BG_BOTTOM = (9, 56, 186)      # #0938ba
CROWN_TOP = (30, 110, 250)    # #1e6efa
CROWN_BOTTOM = (8, 56, 188)   # #0838bc
BADGE_TOP = (255, 255, 255)
BADGE_BOTTOM = (228, 240, 255)  # #e4f0ff
WHITE = (255, 255, 255, 255)

MASTER = 2048
SS = 1  # master is already supersampled for every target size


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient_rgb(size, top, bottom):
    """Diagonal blue gradient with a soft top-left highlight, rendered small then upscaled."""
    n = 256
    img = Image.new('RGB', (n, n))
    px = img.load()
    for y in range(n):
        for x in range(n):
            t = (x * 0.34 + y * 0.66) / (n - 1)
            # hold the light blue a little longer near the top, matching the UI mark
            tt = t ** 0.9
            base = lerp(top, bottom, tt)
            # soft highlight near top-left
            dx = (x / (n - 1)) - 0.24
            dy = (y / (n - 1)) - 0.14
            d = math.sqrt(dx * dx + dy * dy)
            hl = max(0.0, 1.0 - d / 0.72) ** 2 * 0.16
            px[x, y] = lerp(base, (255, 255, 255), hl)
    return img.resize((size, size), Image.LANCZOS).convert('RGBA')


def vertical_gradient(size, top, bottom, alpha=255):
    strip = Image.new('RGBA', (1, size))
    px = strip.load()
    for y in range(size):
        t = y / max(1, size - 1)
        c = lerp(top, bottom, t)
        px[0, y] = (c[0], c[1], c[2], alpha)
    return strip.resize((size, size), Image.NEAREST)


def rounded_mask(size, radius_ratio):
    m = Image.new('L', (size, size), 0)
    d = ImageDraw.Draw(m)
    r = round(size * radius_ratio)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=r, fill=255)
    return m


def circle_mask(size):
    m = Image.new('L', (size, size), 0)
    ImageDraw.Draw(m).ellipse([0, 0, size - 1, size - 1], fill=255)
    return m


def crown_mask(M, scale=1.0, cy_shift=0.0):
    """Rounded crown silhouette (mask) centered on a M x M canvas."""
    def P(x, y):
        return ((0.5 + (x - 0.5) * scale) * M, (0.5 + (y - 0.5) * scale + cy_shift) * M)

    def R(v):
        return v * scale * M

    m = Image.new('L', (M, M), 0)
    d = ImageDraw.Draw(m)

    # Main crown body: three peaks with two valleys
    body = [
        P(0.365, 0.606),
        P(0.325, 0.392),
        P(0.432, 0.468),
        P(0.500, 0.342),
        P(0.568, 0.468),
        P(0.675, 0.392),
        P(0.635, 0.606),
    ]
    d.polygon(body, fill=255)

    # Round the tips / valleys so nothing is razor sharp at small sizes
    for (x, y, r) in [
        (0.325, 0.392, 0.030),
        (0.500, 0.342, 0.032),
        (0.675, 0.392, 0.030),
        (0.432, 0.468, 0.022),
        (0.568, 0.468, 0.022),
    ]:
        cx, cy = P(x, y)
        rr = R(r)
        d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=255)

    # Solid pill base; slightly wider than the crown body so the silhouette stays clean
    x0, y0 = P(0.352, 0.545)
    x1, y1 = P(0.648, 0.634)
    rad = R(0.034)
    d.rounded_rectangle([x0, y0, x1, y1], radius=rad, fill=255)
    return m


def make_base(M):
    """Complete icon artwork on a full-bleed square (opaque)."""
    canvas = gradient_rgb(M, BG_TOP, BG_BOTTOM)
    d = ImageDraw.Draw(canvas)

    cx = cy = M * 0.5

    # Orbit ring + one satellite dot: reads as a circle of devices
    ring_r = M * 0.376
    ring_w = max(2, round(M * 0.010))
    d.ellipse(
        [cx - ring_r, cy - ring_r, cx + ring_r, cy + ring_r],
        outline=(255, 255, 255, 50),
        width=ring_w,
    )
    ang = math.radians(-48)
    dx = cx + math.cos(ang) * ring_r
    dy = cy + math.sin(ang) * ring_r
    dot_r = M * 0.023
    d.ellipse([dx - dot_r, dy - dot_r, dx + dot_r, dy + dot_r], fill=(240, 248, 255, 255))

    # Soft shadow under the white badge
    disc_r = M * 0.295
    shadow = Image.new('RGBA', (M, M), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.ellipse(
        [cx - disc_r, cy - disc_r + M * 0.026, cx + disc_r, cy + disc_r + M * 0.026],
        fill=(4, 26, 92, 105),
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(M * 0.030))
    canvas = Image.alpha_composite(canvas, shadow)

    # White badge disc with a gentle top-to-bottom tint
    badge = vertical_gradient(M, BADGE_TOP, BADGE_BOTTOM).convert('RGBA')
    mask = Image.new('L', (M, M), 0)
    ImageDraw.Draw(mask).ellipse([cx - disc_r, cy - disc_r, cx + disc_r, cy + disc_r], fill=255)
    canvas.paste(badge, (0, 0), mask)

    # Subtle inner rim to make the disc feel dimensional on dark backgrounds
    rim = Image.new('RGBA', (M, M), (0, 0, 0, 0))
    ImageDraw.Draw(rim).ellipse(
        [cx - disc_r, cy - disc_r, cx + disc_r, cy + disc_r],
        outline=(255, 255, 255, 150),
        width=max(2, round(M * 0.004)),
    )
    canvas = Image.alpha_composite(canvas, rim)

    # Crown
    cm = crown_mask(M)
    crown_fill = vertical_gradient(M, CROWN_TOP, CROWN_BOTTOM).convert('RGBA')
    canvas.paste(crown_fill, (0, 0), cm)
    return canvas


def make_foreground(M):
    """Android adaptive-icon foreground: transparent canvas, white badge + crown in safe zone."""
    canvas = Image.new('RGBA', (M, M), (0, 0, 0, 0))
    cx = cy = M * 0.5
    disc_r = M * 0.285

    shadow = Image.new('RGBA', (M, M), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.ellipse(
        [cx - disc_r, cy - disc_r + M * 0.02, cx + disc_r, cy + disc_r + M * 0.02],
        fill=(4, 26, 92, 105),
    )
    canvas = Image.alpha_composite(canvas, shadow.filter(ImageFilter.GaussianBlur(M * 0.026)))

    badge = vertical_gradient(M, BADGE_TOP, BADGE_BOTTOM).convert('RGBA')
    mask = Image.new('L', (M, M), 0)
    ImageDraw.Draw(mask).ellipse([cx - disc_r, cy - disc_r, cx + disc_r, cy + disc_r], fill=255)
    canvas.paste(badge, (0, 0), mask)

    # Crown scaled to match the smaller badge
    scale = (disc_r / (M * 0.295)) * 0.96
    cm = crown_mask(M, scale=scale, cy_shift=0.0)
    crown_fill = vertical_gradient(M, CROWN_TOP, CROWN_BOTTOM).convert('RGBA')
    canvas.paste(crown_fill, (0, 0), cm)
    return canvas


def make_splash(width, height):
    """Light splash screen with the rounded Send King icon centered (icon art already rounded)."""
    n = 256
    bg = Image.new('RGB', (n, n))
    px = bg.load()
    for y in range(n):
        for x in range(n):
            dx = (x / (n - 1) - 0.5) * 2
            dy = (y / (n - 1) - 0.5) * 2
            d = min(1.0, math.sqrt(dx * dx + dy * dy))
            t = d ** 1.4
            px[x, y] = lerp((255, 255, 255), (234, 242, 255), t)
    canvas = bg.resize((width, height), Image.LANCZOS).convert('RGBA')

    icon_size = max(96, round(min(width, height) * 0.22))
    icon = ROUNDED_MASTER.resize((icon_size, icon_size), Image.LANCZOS)

    # Soft shadow behind the tile
    shadow = Image.new('RGBA', (width, height), (0, 0, 0, 0))
    alpha = icon.getchannel('A').point(lambda a: int(a * 0.24))
    shadow_tile = Image.new('RGBA', (icon_size, icon_size), (10, 40, 120, 255))
    shadow_tile.putalpha(alpha)
    ox = (width - icon_size) // 2
    oy = (height - icon_size) // 2
    shadow.paste(shadow_tile, (ox, oy + round(icon_size * 0.045)), alpha)
    shadow = shadow.filter(ImageFilter.GaussianBlur(max(2, icon_size * 0.06)))
    canvas = Image.alpha_composite(canvas, shadow)
    canvas.paste(icon, (ox, oy), icon)
    return canvas.convert('RGB')


def save_png(img, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path, 'PNG', optimize=True)


def downsample(master, size):
    return master.resize((size, size), Image.LANCZOS)


# Build the shared masters once (2048 px).
BASE_MASTER = make_base(MASTER)
ROUNDED_MASTER = BASE_MASTER.copy()
ROUNDED_MASTER.putalpha(rounded_mask(MASTER, 0.225))
CIRCLE_MASTER = BASE_MASTER.copy()
CIRCLE_MASTER.putalpha(circle_mask(MASTER))
FOREGROUND_MASTER = make_foreground(MASTER)


def main():
    # ---- desktop (electron-builder) ----
    save_png(BASE_MASTER.resize((1024, 1024), Image.LANCZOS), os.path.join(ROOT, 'build', 'icon.png'))
    ico_base = downsample(ROUNDED_MASTER, 256).convert('RGBA')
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
            save_png(downsample(ROUNDED_MASTER, s), os.path.join(res, f'mipmap-{dpi}', 'ic_launcher.png'))
            save_png(downsample(CIRCLE_MASTER, s), os.path.join(res, f'mipmap-{dpi}', 'ic_launcher_round.png'))
        for dpi, s in foreground.items():
            save_png(downsample(FOREGROUND_MASTER, s), os.path.join(res, f'mipmap-{dpi}', 'ic_launcher_foreground.png'))
        bg_xml = os.path.join(res, 'values', 'ic_launcher_background.xml')
        with open(bg_xml, 'w', encoding='utf-8') as f:
            f.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#0E47D2</color>\n</resources>\n')
        print('android icons ->', res)

    # ---- iOS AppIcon ----
    ios_icon_dir = os.path.join(ROOT, 'ios', 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset')
    if os.path.isdir(ios_icon_dir):
        save_png(BASE_MASTER.resize((1024, 1024), Image.LANCZOS), os.path.join(ios_icon_dir, 'AppIcon-512@2x.png'))
        print('ios icon ->', ios_icon_dir)

    # ---- Android launch splash screens ----
    android_splash = []
    for dirpath, _dirs, files in os.walk(res):
        if 'splash.png' in files:
            android_splash.append(os.path.join(dirpath, 'splash.png'))
    for path in sorted(android_splash):
        with Image.open(path) as old:
            w, h = old.size
        save_png(make_splash(w, h), path)
    if android_splash:
        print('android splash ->', len(android_splash), 'files')

    # ---- iOS launch splash screens ----
    ios_splash_dir = os.path.join(ROOT, 'ios', 'App', 'App', 'Assets.xcassets', 'Splash.imageset')
    if os.path.isdir(ios_splash_dir):
        splash = make_splash(2732, 2732)
        for name in ('splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png'):
            save_png(splash, os.path.join(ios_splash_dir, name))
        print('ios splash ->', ios_splash_dir)

    print('desktop icons ->', os.path.join(ROOT, 'build'))


if __name__ == '__main__':
    main()