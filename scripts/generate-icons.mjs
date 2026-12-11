#!/usr/bin/env node
/**
 * Placeholder-Icon-Generator (Bau-Session, kein Bild-Asset im Repo).
 * Schreibt `icon-source.png` (1024×1024, RGBA) ins Repo-Root — die Quelldatei
 * für `npx tauri icon icon-source.png`, das daraus alle Formate nach
 * src-tauri/icons/ erzeugt (icon.ico, icon.icns, PNGs). Die Datei ist
 * nicht eingecheckt (.gitignore). `app-icon.png` ist dagegen das Logo
 * für die README und wird von diesem Skript NICHT angefasst.
 *
 * Ehrlicher Hinweis: Das Motiv ist ein Platzhalter (Pixel-Kaktus auf
 * Verlauf), KEINE finale Produktgrafik. Vor dem Release durch echtes
 * Artwork ersetzen (dann einfach `npx tauri icon <neu.png>` erneut laufen).
 *
 * Nur Node-Builtins (zlib/fs/path), keine Dependencies.
 * Status: implementiert — Ausgang wird erst beim echten Lauf geprüft.
 */

import { deflateSync, crc32 } from "node:zlib";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const SIZE = 1024;
/** RGBA-Puffer, anfangs volltransparent. */
const buf = Buffer.alloc(SIZE * SIZE * 4);

function px(x, y, [r, g, b, a = 255]) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE || a === 0) return;
  const i = (y * SIZE + x) * 4;
  const srcA = a / 255;
  const dstA = buf[i + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  buf[i + 0] = Math.round((r * srcA + buf[i + 0] * dstA * (1 - srcA)) / outA);
  buf[i + 1] = Math.round((g * srcA + buf[i + 1] * dstA * (1 - srcA)) / outA);
  buf[i + 2] = Math.round((b * srcA + buf[i + 2] * dstA * (1 - srcA)) / outA);
  buf[i + 3] = Math.round(outA * 255);
}

function rect(x0, y0, w, h, color) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) px(x, y, color);
  }
}

/** Ausgefüllter Kreis (für abgerundete Kaktus-Kappen). */
function circle(cx, cy, r, color) {
  for (let y = cy - r; y <= cy + r; y++) {
    for (let x = cx - r; x <= cx + r; x++) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= r * r) px(x, y, color);
    }
  }
}

/** Abgerundetes Rechteck (Radius via Viertelkreisen an den Ecken). */
function roundedRect(x0, y0, w, h, r, color) {
  rect(x0 + r, y0, w - 2 * r, h, color);
  rect(x0, y0 + r, w, h - 2 * r, color);
  circle(x0 + r, y0 + r, r, color);
  circle(x0 + w - r - 1, y0 + r, r, color);
  circle(x0 + r, y0 + h - r - 1, r, color);
  circle(x0 + w - r - 1, y0 + h - r - 1, r, color);
}

/* ---- Motiv: vertikaler Dunkelgrün-Verlauf + Kaktus im Topf ---- */

const TOP = [15, 36, 26]; // #0f241a
const BOTTOM = [30, 58, 42]; // #1e3a2a
for (let y = 0; y < SIZE; y++) {
  const t = y / (SIZE - 1);
  const color = [
    Math.round(TOP[0] + (BOTTOM[0] - TOP[0]) * t),
    Math.round(TOP[1] + (BOTTOM[1] - TOP[1]) * t),
    Math.round(TOP[2] + (BOTTOM[2] - TOP[2]) * t),
    255,
  ];
  rect(0, y, SIZE, 1, color);
}

const CACTUS = [52, 211, 153]; // #34d399 (mintgrün)
const CACTUS_DARK = [22, 163, 114]; // Schattenseite
const POT = [180, 83, 9]; // #b45309 terracotta
const POT_RIM = [217, 119, 6]; // #d97706

// Stamm
roundedRect(470, 250, 84, 460, 42, CACTUS);
rect(512, 260, 42, 440, CACTUS_DARK); // rechte Schattenseite
circle(512, 250, 42, CACTUS);

// Linker Arm
rect(380, 470, 110, 56, CACTUS);
roundedRect(380, 360, 56, 166, 28, CACTUS);
circle(408, 360, 28, CACTUS);

// Rechter Arm
rect(534, 540, 110, 56, CACTUS);
roundedRect(588, 430, 56, 166, 28, CACTUS);
circle(616, 430, 28, CACTUS);

// Topf
rect(392, 700, 240, 44, POT_RIM);
rect(420, 744, 184, 120, POT);
rect(512, 744, 92, 120, [146, 64, 14]); // Schatten

/* ---- PNG-Encoding (RGBA, 8 Bit, Filter 0, zlib-Deflate) ---- */

function chunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // Bit-Tiefe
ihdr[9] = 6; // Farbraum: RGBA
ihdr[10] = 0; // Kompression
ihdr[11] = 0; // Filter
ihdr[12] = 0; // kein Interlace

const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) {
  const rowStart = y * (SIZE * 4 + 1);
  raw[rowStart] = 0; // Filter: None
  buf.copy(raw, rowStart + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
}

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

const outPath = resolve(import.meta.dirname, "..", "icon-source.png");
writeFileSync(outPath, png);
console.log(`✓ ${outPath} geschrieben (${png.length} Bytes, ${SIZE}×${SIZE} RGBA)`);
console.log("  Nächster Schritt: npx tauri icon icon-source.png");
