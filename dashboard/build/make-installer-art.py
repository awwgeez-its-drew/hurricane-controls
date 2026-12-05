#!/usr/bin/env python3
"""Generate the branded Windows installer art from build/icon.png (the siren render).

Writes (next to this script): installerSidebar.bmp (164x314), uninstallerSidebar.bmp,
installerHeader.bmp (150x57), installer.ico, and license.txt (a copy of the repo LICENSE).
Run:  python3 dashboard/build/make-installer-art.py     (needs Pillow)
The outputs are committed; CI does not run this.
"""
import os
import shutil
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
BG, PANEL, LINE, TEXT, MUTE, ACCENT = '#0e1116', '#161b22', '#2a323d', '#e6edf3', '#8b98a8', '#58a6ff'
FONTS = ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf']
FONTS_R = ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf']


def font(paths, size):
    for p in paths:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


icon = Image.open(os.path.join(HERE, 'icon.png')).convert('RGBA')


def paste_icon(img, size, xy):
    ic = icon.resize((size, size), Image.LANCZOS)
    img.paste(ic, xy, ic)


def glow(img, cx, cy, r):
    """Soft accent glow behind the siren."""
    g = Image.new('RGBA', img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(g)
    for i in range(r, 0, -2):
        a = int(70 * (1 - i / r) ** 2)
        d.ellipse([cx - i, cy - i, cx + i, cy + i], fill=(88, 166, 255, a))
    img.alpha_composite(g)


def sidebar():
    w, h = 164, 314
    img = Image.new('RGBA', (w, h), BG)
    d = ImageDraw.Draw(img)
    for y in range(h):   # subtle top-to-bottom lift
        c = int(14 + 10 * y / h)
        d.line([(0, y), (w, y)], fill=(c, c + 3, c + 8, 255))
    glow(img, w // 2, 105, 90)
    paste_icon(img, 112, ((w - 112) // 2, 50))
    d = ImageDraw.Draw(img)
    d.text((w // 2, 190), 'Hurricane', font=font(FONTS, 19), fill=TEXT, anchor='mm')
    d.text((w // 2, 212), 'Siren', font=font(FONTS, 19), fill=ACCENT, anchor='mm')
    d.line([(34, 236), (w - 34, 236)], fill=LINE, width=1)
    d.text((w // 2, 254), 'Controls dashboard', font=font(FONTS_R, 11), fill=MUTE, anchor='mm')
    d.rectangle([0, h - 5, w, h], fill=ACCENT)
    return img.convert('RGB')


def header():
    w, h = 150, 57
    img = Image.new('RGBA', (w, h), BG)
    d = ImageDraw.Draw(img)
    d.rectangle([0, h - 3, w, h], fill=ACCENT)
    paste_icon(img, 40, (w - 48, 6))
    d = ImageDraw.Draw(img)
    d.text((8, 18), 'Hurricane', font=font(FONTS, 13), fill=TEXT, anchor='lm')
    d.text((8, 36), 'Siren', font=font(FONTS, 13), fill=ACCENT, anchor='lm')
    return img.convert('RGB')


# Windows' installer shows the bitmaps on its own light/dark chrome, so 24-bit BMP, no alpha.
sidebar().save(os.path.join(HERE, 'installerSidebar.bmp'), 'BMP')
shutil.copyfile(os.path.join(HERE, 'installerSidebar.bmp'), os.path.join(HERE, 'uninstallerSidebar.bmp'))
header().save(os.path.join(HERE, 'installerHeader.bmp'), 'BMP')
icon.save(os.path.join(HERE, 'installer.ico'), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
lic = os.path.join(HERE, '..', '..', 'LICENSE')
shutil.copyfile(lic, os.path.join(HERE, 'license.txt'))
print('ok')
