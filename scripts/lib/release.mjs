/**
 * Reine Hilfen für den Release-Bau (kein Netz, kein Dateizugriff): Versions-Kohärenz, Download-Adressen,
 * Prüfsummen und `latest.json` für den Updater. Das Skript `release-linux.mjs` benutzt sie; die Tests liegen daneben.
 */

import { createHash } from "node:crypto";

export const REPO = "Avacon00/CactusStreamBot-V3";

/** Alle Fundstellen der App-Version müssen gleich sein. */
export function versionProblems(versions) {
  const entries = Object.entries(versions);
  const first = entries[0]?.[1];
  const bad = entries.filter(([, v]) => typeof v !== "string" || v === "" || v !== first);
  return bad.length === 0 ? [] : [`app versions differ: ${entries.map(([k, v]) => `${k}=${v}`).join(", ")}`];
}

/** Erlaubt `3.0.0` und `3.0.0-alpha.1`; alles andere ist kein Release-Stand. */
export function isReleaseVersion(version) {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version);
}

/** Datei-Adresse in den GitHub-Veröffentlichungen (Tag `v<version>`). */
export function releaseDownloadUrl(version, file, repo = REPO) {
  return `https://github.com/${repo}/releases/download/v${version}/${encodeURIComponent(file)}`;
}

/** Dateien genau dieser Version und Architektur; Reste früherer Läufe im Bundle-Ordner stören nicht. */
export function releaseArtifacts(names, version, suffix) {
  return names.filter((name) => name.endsWith(`_${version}_amd64${suffix}`));
}

/** `SHA256SUMS` im Format von `sha256sum` ("<hash>  <datei>"), nach Dateiname sortiert. */
export function sha256Sums(files) {
  return (
    [...files]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((f) => `${createHash("sha256").update(f.bytes).digest("hex")}  ${f.name}`)
      .join("\n") + "\n"
  );
}

/**
 * `latest.json` für das Updater-Plugin. `platforms` bildet Ziel (`linux-x86_64`) auf { signature, file } ab;
 * die Signatur ist der Inhalt der `.sig`-Datei (Text, unverändert).
 */
export function buildLatestJson({ version, notes, pubDate, platforms, repo = REPO }) {
  if (!isReleaseVersion(version)) throw new Error(`not a release version: ${version}`);
  const out = {};
  for (const [target, { signature, file }] of Object.entries(platforms)) {
    if (typeof signature !== "string" || signature.trim() === "") throw new Error(`missing signature for ${target}`);
    out[target] = { signature: signature.trim(), url: releaseDownloadUrl(version, file, repo) };
  }
  if (Object.keys(out).length === 0) throw new Error("no platforms");
  return { version, notes: notes ?? "", pub_date: pubDate, platforms: out };
}

/** Der Befehl, den der Mensch zum Veröffentlichen ausführt (das Skript führt ihn nie selbst aus). */
export function publishCommand(version, dir, repo = REPO) {
  return `gh release create v${version} ${dir}/* --repo ${repo} --title "CactusStreamBot ${version}" --notes "CactusStreamBot ${version}" ${version.includes("-") ? "--prerelease" : "--latest"}`;
}
