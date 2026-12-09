/**
 * Video-Metadaten für !sr (§16) über den ÖFFENTLICHEN YouTube-oEmbed-
 * Endpunkt: kein API-Key, keine Secrets, keine Nutzerdaten im Request.
 * Liefert Titel + Kanal; wirft bei Netzwerk-/Formatfehlern — der Hook
 * antwortet dann ehrlich („nicht prüfbar") statt still.
 */

export interface SongMetadata {
  title: string;
  channelTitle: string;
}

const OEMBED_URL = "https://www.youtube.com/oembed";
const FETCH_TIMEOUT_MS = 8000;

export async function lookupSongMetadata(videoId: string): Promise<SongMetadata> {
  const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  const res = await fetch(`${OEMBED_URL}?format=json&url=${encodeURIComponent(watchUrl)}`, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    // 401/404 = Video nicht einbettbar/existent — Grund ohne Secrets nennen.
    throw new Error(`oEmbed answered HTTP ${res.status}`);
  }
  const body = (await res.json()) as { title?: unknown; author_name?: unknown };
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const channelTitle = typeof body.author_name === "string" ? body.author_name.trim() : "";
  if (title === "") throw new Error("oEmbed returned no title");
  return { title, channelTitle };
}
