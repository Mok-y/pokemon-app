"""Builds the MOKDEX app icons and iPhone splash screens from assets/mokdex-logo-source.png.

Run from the project folder:  python tools/make-icons.py   (needs Pillow: pip install Pillow)
The source image is the icon (rounded square) with the MOKDEX wordmark underneath.
If you replace the source with a different layout, update ICON_BOX and TEXT_BOX.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageChops

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'assets' / 'mokdex-logo-source.png'
OUT = ROOT / 'icons'
ICON_BOX = (72, 15, 442, 385)   # the rounded-square icon, trimmed just inside its rim
TEXT_BOX = (127, 399, 387, 443)  # the MOKDEX wordmark
RADIUS = 0.19                    # corner radius of the icon artwork, as a fraction of its width

# iPhone portrait splash screens: pixel width, pixel height, css width, css height, device pixel ratio
SPLASHES = [
    (1320, 2868, 440, 956, 3), (1260, 2736, 420, 912, 3), (1206, 2622, 402, 874, 3),
    (1290, 2796, 430, 932, 3), (1179, 2556, 393, 852, 3), (1284, 2778, 428, 926, 3),
    (1170, 2532, 390, 844, 3), (1125, 2436, 375, 812, 3), (1242, 2688, 414, 896, 3),
    (828, 1792, 414, 896, 2), (750, 1334, 375, 667, 2),
]

src = Image.open(SRC).convert('RGB')
icon = src.crop(ICON_BOX)


def square(size):
    """Full-bleed square (iOS applies its own rounded mask)."""
    return icon.resize((size, size), Image.LANCZOS)


def rounded(size):
    """Icon with transparent rounded corners, for PC/Android installs and the splash."""
    scale = 4
    mask = Image.new('L', (size * scale, size * scale), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size * scale - 1, size * scale - 1), radius=int(size * scale * RADIUS), fill=255)
    out = square(size).convert('RGBA')
    out.putalpha(mask.resize((size, size), Image.LANCZOS))
    return out


def wordmark(width):
    """MOKDEX text as white on transparent, keyed from its dark background."""
    text = src.crop(TEXT_BOX).convert('L')
    h = round(text.height * width / text.width)
    text = text.resize((width, h), Image.LANCZOS)
    bg = 40
    alpha = text.point(lambda v: max(0, min(255, (v - bg) * 255 // (235 - bg))))
    out = Image.new('RGBA', text.size, (245, 245, 247, 0))
    out.putalpha(alpha)
    return out


OUT.mkdir(exist_ok=True)
for old in OUT.glob('*.png'):
    old.unlink()

square(180).save(OUT / 'icon-180.png', optimize=True)          # apple-touch-icon
rounded(192).save(OUT / 'icon-192.png', optimize=True)
rounded(512).save(OUT / 'icon-512.png', optimize=True)
rounded(32).save(OUT / 'favicon-32.png', optimize=True)

# Maskable: artwork inside the 80% safe zone on a matching dark background.
mask_bg = Image.new('RGBA', (512, 512), (16, 16, 18, 255))
inner = rounded(400)
mask_bg.alpha_composite(inner, (56, 56))
mask_bg.convert('RGB').save(OUT / 'icon-maskable-512.png', optimize=True)

for w, h, cw, ch, dpr in SPLASHES:
    canvas = Image.new('RGBA', (w, h), (0, 0, 0, 255))
    size = round(w * 0.40)
    ic = rounded(size)
    word = wordmark(round(size * 0.78))
    gap = round(size * 0.10)
    top = (h - (size + gap + word.height)) // 2
    canvas.alpha_composite(ic, ((w - size) // 2, top))
    canvas.alpha_composite(word, ((w - word.width) // 2, top + size + gap))
    canvas.convert('RGB').save(OUT / f'splash-{w}x{h}.png', optimize=True)

print('Wrote', len(list(OUT.glob('*.png'))), 'images to', OUT)
