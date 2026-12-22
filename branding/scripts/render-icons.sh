#!/usr/bin/env bash
# Regenerates every Showrun icon from branding/source-assets. Needs rsvg-convert,
# ImageMagick (magick) and python3. Run from the repository root.
set -euo pipefail
src=branding/source-assets

for s in 16 32 64 128 256 512 1024; do
	rsvg-convert -w "$s" -h "$s" "$src/showrun-icon.svg" -o "public/app-icons/showrun-$s.png"
done
for s in 32 128 512; do
	rsvg-convert -w "$s" -h "$s" "$src/showrun-icon-mac.svg" -o "public/app-icons/showrunmac-$s.png"
done
for s in 16 24 32 48 64 128 256 512 1024; do
	rsvg-convert -w "$s" -h "$s" "$src/showrun-icon.svg" -o "icons/icons/png/${s}x${s}.png"
done
magick icons/icons/png/{16x16,24x24,32x32,48x48,64x64,128x128,256x256}.png icons/icons/win/icon.ico
rsvg-convert -w 44 -h 44 "$src/showrun-icon.svg" -o build/appx/Square44x44Logo.png
rsvg-convert -w 150 -h 150 "$src/showrun-icon.svg" -o build/appx/Square150x150Logo.png
rsvg-convert -w 50 -h 50 "$src/showrun-icon.svg" -o build/appx/StoreLogo.png
magick -size 310x150 xc:none \( -background none -density 300 "$src/showrun-icon.svg" -resize 120x120 \) \
	-gravity center -composite build/appx/Wide310x150Logo.png

# macOS .icns with PNG payloads.
python3 - <<'EOF'
import struct
base = "icons/icons/png/"
types = [("icp4", 16), ("icp5", 32), ("ic07", 128), ("ic08", 256), ("ic09", 512), ("ic10", 1024),
         ("ic11", 32), ("ic12", 64), ("ic13", 256), ("ic14", 512)]
chunks = b""
for kind, size in types:
    data = open(f"{base}{size}x{size}.png", "rb").read()
    chunks += kind.encode() + struct.pack(">I", len(data) + 8) + data
open("icons/icons/mac/icon.icns", "wb").write(b"icns" + struct.pack(">I", len(chunks) + 8) + chunks)
EOF
rsvg-convert -w 660 -h 400 "$src/dmg-background.svg" -o build/dmg-background.png
rsvg-convert -w 1320 -h 800 "$src/dmg-background.svg" -o build/dmg-background@2x.png
