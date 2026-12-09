/**
 * YouTube-Parser für den !sr-Chat-Trigger (§16): erkennt Link-Formate und
 * rohe 11-Zeichen-IDs. Rein und ohne Netz — der Hook behandelt Trefferlosig-
 * keit als „ungültiger Link", nie als Erfolg (§06).
 *
 * Offene Punkte (ehrlich): durationSec und contentRating (allowExplicit-Gate)
 * liefert nur die YouTube-Data-API mit Key — hier nicht bestreitbar; der
 * Eintrag bleibt ohne Länge, das Overlay/Player kommt damit aus.
 */

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

const PATH_MARKERS = ["embed", "shorts", "live", "v"];

/** Gibt die kanonale Video-ID zurück oder null (kein erkennbarer Link). */
export function parseYouTubeVideoId(raw: string): string | null {
  const value = raw.trim();
  if (value === "") return null;

  // Rohe ID ohne Schema/Host.
  if (VIDEO_ID.test(value)) return value;

  let url: URL;
  try {
    url = new URL(value.startsWith("http") ? value : `https://${value}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");

  if (host === "youtu.be") {
    // Segment UNGETEILT prüfen: slice(0,11) würde z. B.
    // „youtu.be/dQw4w9WgXcQEXTRA" fälschlich als gültige ID durchwinken
    // (False-Positive — es würde ein anderes Video eingereiht).
    const seg = url.pathname.split("/")[1] ?? "";
    return VIDEO_ID.test(seg) ? seg : null;
  }

  if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com") {
    const v = url.searchParams.get("v");
    if (v !== null && VIDEO_ID.test(v)) return v;
    const parts = url.pathname.split("/").filter((p) => p !== "");
    const marker = parts.length >= 2 && PATH_MARKERS.includes(parts[0] ?? "");
    const id = parts[1] ?? "";
    return marker && VIDEO_ID.test(id) ? id : null;
  }

  return null;
}
