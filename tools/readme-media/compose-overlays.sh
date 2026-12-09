#!/usr/bin/env bash
# Setzt aus den transparenten Overlay-Aufnahmen zwei Collagen zusammen (Hintergrund: Farbverlauf wie ein Stream).
# Aufruf: compose-overlays.sh <Eingabeordner> <Ausgabeordner>
set -euo pipefail
in="${1:?Eingabeordner}"; out="${2:?Ausgabeordner}"
mkdir -p "$out" "$in/tiles"

tile() { # <datei> <breite> <hoehe> <label> <ziel>
  convert -size "$2x$3" gradient:'#2a3b63-#1a1330' \
    \( "$1" -trim +repage -resize "$(( $2 - 140 ))x$(( $3 - 120 ))" \) -gravity center -composite \
    -gravity southwest -fill '#c9d1e8' -pointsize 22 -annotate +24+16 "$4" "$5"
}

# 1) Eine Alert-Art in allen sieben Studio-Themes
declare -A THEME_LABELS=(
  [neon]="Cactus Cyber Pulse"
  [soft]="Cactus Cozy Pastel"
  [retro]="Cactus Arcade Terminal"
  [glass]="Cactus Frosted Glass"
  [minimal]="Cactus Floating HUD"
  [broadcast]="Cactus Broadcast HUD"
  [seasonal]="Cactus Seasonal Edition"
)
i=0
for theme in neon soft retro glass minimal broadcast seasonal; do
  tile "$in/alerts--cactus-$theme.png" 820 300 "${THEME_LABELS[$theme]}" "$in/tiles/theme-$i.png"; i=$((i+1))
done
convert -size 820x300 xc:'#0e1420' "$in/tiles/theme-7.png"
montage "$in"/tiles/theme-[0-7].png -tile 2x -geometry +10+10 -background '#0e1420' "$in/themes.png"

# 2) Sechs verschiedene Overlays in ihrem jeweiligen Studio-Standard-Theme
i=0
for route in alerts poll-prediction goals song-queue subathon shoutout; do
  tile "$in/$route--cactus-neon.png" 620 360 "$route" "$in/tiles/set-$i.png"; i=$((i+1))
done
montage "$in"/tiles/set-[0-5].png -tile 3x -geometry +10+10 -background '#0e1420' "$in/set.png"

cp "$in/themes.png" "$out/overlay-themes.png"
cp "$in/set.png" "$out/overlay-set.png"
echo "fertig"
