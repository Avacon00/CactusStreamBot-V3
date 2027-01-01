/**
 * Sound-Laufzeit (§13/§16, Hooks-Schicht): Kanalpunkte-Redemptions mit
 * Sound-Mapping spielen den zugeordneten Soundboard-Sound.
 *
 * Ehrlichkeit:
 * - Mapping deaktiviert, Sound gelöscht oder Sound im Soundboard deaktiviert
 *   → still (Nutzerentscheid, kein Fehler).
 * - Abspielfehler (Datei fehlt/nicht dekodierbar/Autoplay) → Warnung; der
 *   Soundboard-Seitenpfad zeigt dieselben Fehler sichtbar (§16).
 * - Recap kennt kein „sound-played"-Ereignis (Vertrag) — Sounds tauchen
 *   dort nicht auf; erfunden wird nichts (§07).
 *
 * Ausgabeweg: Reward-Sounds rufen dasselbe `soundboardService.play` wie die
 * Soundboard-Seite und der Dashboard-Schnellzugriff — bei aktiviertem
 * OBS-Routing (`audio.obsRoutingEnabled`) geht der Sound über die
 * Browserquelle „Cactus" in den Stream, sonst ins Webview; scheitert der
 * Streamweg, meldet das der Service sichtbar und hört lokal weiter
 * (Details: services/soundboard/stream-output.ts). Der frühere openPoint
 * „Sound-Signalweg existiert nicht" ist damit erledigt — der Weg ist die
 * vorhandene Gateway-Route "audio", kein neues Overlay.
 */

import type { RedemptionEvent, RewardMapping } from "@cactus/contracts";
import { soundboardService } from "@/services/soundboard";
import { useSoundsStore } from "@/stores/useSoundsStore";

/** Redemption mit aktivem Sound-Mapping → Sound abspielen (best-effort). */
export function runSoundForRedemption(
  event: RedemptionEvent,
  mappings: readonly RewardMapping[],
): void {
  const mapping = mappings.find(
    (m) => m.rewardId === event.rewardId && m.enabled && m.kind === "sound",
  );
  if (mapping === undefined || mapping.soundId === undefined) return;

  const sound = useSoundsStore.getState().items.find((s) => s.id === mapping.soundId);
  if (sound === undefined) {
    console.warn(
      `[sounds] mapping "${mapping.rewardTitle}" references missing sound ${mapping.soundId}`,
    );
    return;
  }
  if (!sound.enabled) return; // im Soundboard deaktiviert → still

  void soundboardService.play(sound).catch((err: unknown) => {
    console.warn(
      "%s", `[sounds] playback failed for "${sound.name}":`,
      err instanceof Error ? err.message : String(err),
    );
  });
}
