/**
 * Umgebung für Rust-Bauten, die in eine Veröffentlichung gehen: Pfade der Bauumgebung (Benutzername, Projektordner,
 * Cargo- und Rustup-Ordner) werden umgeschrieben. Sonst stehen sie in der Programmdatei, zum Beispiel als
 * `/home/<name>/.cargo/registry/...` in den Quellangaben der Panik-Meldungen.
 */

import { homedir } from "node:os";
import path from "node:path";

/**
 * Flags als Liste. Bei mehreren passenden `--remap-path-prefix` gilt das zuletzt genannte, deshalb steht das
 * Allgemeine (Home) vorn und das Besondere (Projekt, Cargo, Rustup) dahinter.
 */
export function remapFlags(root, env = process.env, home = homedir()) {
  const cargoHome = env.CARGO_HOME || path.join(home, ".cargo");
  const rustupHome = env.RUSTUP_HOME || path.join(home, ".rustup");
  return [
    `--remap-path-prefix=${home}=/home/build`,
    `--remap-path-prefix=${rustupHome}=/rustup`,
    `--remap-path-prefix=${cargoHome}=/cargo`,
    `--remap-path-prefix=${root}=/build`,
  ];
}

/**
 * `env` mit den Umschreibungen in `CARGO_ENCODED_RUSTFLAGS` (durch 0x1f getrennt, damit Pfade mit Leerzeichen halten).
 * Schon gesetzte Flags aus `CARGO_ENCODED_RUSTFLAGS` oder `RUSTFLAGS` bleiben davor erhalten.
 */
export function withRemappedPaths(root, env = process.env, home = homedir()) {
  const existing = env.CARGO_ENCODED_RUSTFLAGS
    ? env.CARGO_ENCODED_RUSTFLAGS.split("\x1f")
    : (env.RUSTFLAGS ?? "").split(/\s+/);
  const flags = [...existing.filter(Boolean), ...remapFlags(root, env, home)];
  const { RUSTFLAGS: _ignored, ...rest } = env;
  return { ...rest, CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f") };
}
