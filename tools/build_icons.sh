#!/usr/bin/env bash
# Generate the browser and install icons from the shared monochrome logo.
# Requires rsvg-convert (librsvg), ImageMagick, and Python 3.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
python3 - <<'PY'
from pathlib import Path
import re
source = Path('icons/shallowmod.svg').read_text()
path = re.search(r'<path\b[^>]*/>', source).group(0)
# Run the Amiga-inspired rainbow along the mark and shade its contour bands lightly.
rainbow = (
    (0, '234ac8'), (0.10, '2253db'), (0.27, '008dc5'), (0.39, '10a75a'),
    (0.51, '61c02f'), (0.63, 'e7df19'), (0.73, 'ffd029'), (0.84, 'fb8c18'),
    (0.93, 'ef481c'), (1, 'd81225'),
)
background = '1b2634'
background_rgb = bytes.fromhex(background)


def gradient(band, strength):
    stops = []
    for offset, color in rainbow:
        tint = ''.join(
            f'{(channel * strength + base * (100 - strength) + 50) // 100:02x}'
            for channel, base in zip(bytes.fromhex(color), background_rgb)
        )
        stops.append(f'<stop offset="{offset:g}" stop-color="#{tint}"/>')
    return (
        f'<linearGradient id="amiga-{band}" gradientUnits="userSpaceOnUse" '
        f'x1="3600" y1="700" x2="6400" y2="9450">{"".join(stops)}</linearGradient>'
    )


gradients = ''.join(gradient(band, strength)
                    for band, strength in enumerate((100, 98, 96, 93, 90, 87, 84)))
# The original path's own 0.1 scale also scales these stroke widths.
mark = re.sub(r'<path\b', '<path id="silhouette"', path.replace('stroke="none"', ''), count=1)
bands = ''.join(f'<use href="#silhouette" fill="none" stroke="url(#amiga-{band})" '
                f'stroke-width="{width}" stroke-linejoin="round"/>'
                for band, width in enumerate((900, 750, 600, 450, 300, 150), start=1))
inner = f'''<defs>{gradients}{mark}<clipPath id="mark">{path}</clipPath></defs>
<rect width="512" height="512" fill="#{background}"{{radius}}/>
<svg x="78" y="78" width="356" height="356" viewBox="48 54 928 928"><use href="#silhouette" fill="url(#amiga-0)"/><g clip-path="url(#mark)">{bands}</g></svg>'''
for filename, radius in (('icons/app-icon.svg', ''), ('favicon.svg', ' rx="112"')):
    Path(filename).write_text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">\n'+inner.replace('{radius}', radius)+'\n</svg>\n')
PY
rsvg-convert -w 1024 -h 1024 icons/app-icon.svg -o "$tmp/square.png"
magick -size 1024x1024 xc:none -fill white -draw 'roundrectangle 0,0,1023,1023,224,224' "$tmp/mask.png"
magick "$tmp/square.png" "$tmp/mask.png" -alpha off -compose CopyOpacity -composite "$tmp/rounded.png"
magick "$tmp/rounded.png" -resize 192x192 -strip icons/icon-192.png
magick "$tmp/rounded.png" -resize 512x512 -strip icons/icon-512.png
magick "$tmp/square.png" -resize 512x512 -alpha off -strip icons/icon-maskable-512.png
magick "$tmp/square.png" -resize 180x180 -alpha off -strip icons/apple-touch-icon.png
magick "$tmp/rounded.png" -define icon:auto-resize=48,32,16 favicon.ico
