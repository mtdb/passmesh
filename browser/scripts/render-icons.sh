#!/usr/bin/env bash
# Renders the extension's PNG icons from src/brand/passmesh-icon.svg.
# Chrome does not accept SVG manifest icons, so the PNGs are committed; run
# this after changing the SVG. Needs rsvg-convert (librsvg) and ImageMagick.
# The 128 px icon has 16 px of transparent padding, as the Chrome Web Store asks.
set -euo pipefail

brand="$(cd "$(dirname "$0")/../src/brand" && pwd)"
svg="$brand/passmesh-icon.svg"
out="$brand/icons"
mkdir -p "$out"

for size in 16 32 48; do
  rsvg-convert --width "$size" --height "$size" --output "$out/passmesh-$size.png" "$svg"
done

tmp="$(mktemp --suffix=.png)"
trap 'rm -f "$tmp"' EXIT
rsvg-convert --width 96 --height 96 --output "$tmp" "$svg"
magick "$tmp" -background none -gravity center -extent 128x128 -strip "PNG32:$out/passmesh-128.png"
