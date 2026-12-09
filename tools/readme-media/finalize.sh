#!/usr/bin/env bash
# Wandelt die Rohaufnahmen in WebP um und legt sie unter docs/media ab; erzeugt je Sprache ein Hero-Bild (Dunkel/Hell geteilt).
# Aufruf: finalize.sh <Aufnahmeordner> <Overlay-Ordner> <Zielordner>
set -euo pipefail
shots="${1:?Aufnahmeordner}"; overlays="${2:?Overlay-Ordner}"; out="${3:?Zielordner}"
q=86

for lang in de en; do
  mkdir -p "$out/$lang"
  for theme in dark light; do
    mkdir -p "$out/$lang/$theme"
    for f in "$shots/$lang/$theme"/*.png; do
      convert "$f" -strip -quality "$q" -define webp:method=6 "$out/$lang/$theme/$(basename "${f%.png}").webp"
    done
  done
  # Hero: links Dunkel, rechts Hell, getrennt durch eine Schräge
  convert "$shots/$lang/dark/dashboard.png" \
    \( "$shots/$lang/light/dashboard.png" \
       \( -size 1600x1000 xc:black -fill white -draw "polygon 1020,0 1600,0 1600,1000 720,1000" \) \
       -alpha off -compose CopyOpacity -composite \) -compose over -composite \
    -stroke '#ffffff55' -strokewidth 3 -draw "line 1020,0 720,1000" \
    -strip -quality "$q" -define webp:method=6 "$out/$lang/hero.webp"
done

mkdir -p "$out"
for n in overlay-themes overlay-set; do
  convert "$overlays/final/$n.png" -strip -quality "$q" -define webp:method=6 "$out/$n.webp"
done
du -sh "$out"; find "$out" -name '*.webp' | wc -l
