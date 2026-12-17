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
# Clip a diagonal, hard-edged rainbow into the original ShallowSID silhouette.
colors = ('#f34f5e', '#f59142', '#f6d04d', '#70c86b', '#43bbc4', '#5186d8', '#a36fcd')
stops = []
for i, color in enumerate(colors):
    stops += [f'<stop offset="{i/len(colors):.6f}" stop-color="{color}"/>',
              f'<stop offset="{(i+1)/len(colors):.6f}" stop-color="{color}"/>']
inner = f'''<defs><linearGradient id="rainbow" x1="0.17" y1="0.17" x2="0.83" y2="0.83">{''.join(stops)}</linearGradient><clipPath id="mark">{path}</clipPath></defs>
<rect width="512" height="512" fill="#292227"{{radius}}/>
<svg x="78" y="78" width="356" height="356" viewBox="48 54 928 928"><rect x="48" y="54" width="928" height="928" fill="url(#rainbow)" clip-path="url(#mark)"/></svg>'''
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
