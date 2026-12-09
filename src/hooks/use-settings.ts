/**
 * useSettingsBootstrap (§4.9 platform): Start-Laden der laufzeitrelevanten
 * Bestände NACH DB-Ready (Gatter-Parameter):
 * - AppSettings (useSettingsStore) — Erscheinungsbild/Audio/Dashboard.
 * - TTS-Settings (ttsService.loadSettings) — enqueue davor wäre Produktfehler
 *   (tts/index.ts dokumentiert das); Lesefehler werden GEWORFEN und hier
 *   SICHTBAR getoastet (§06: kein stiller Default-Betrieb).
 * - Commands/Sounds/Songrequests — die Chat-/Reward-Pipeline arbeitet gegen
 *   die Stores; Seiten laden beim Mount zusätzlich selbst (idempotent).
 *
 * Einmal-Semantik über Modul-Flag: StrictMode-Doppelmount und Shell-Remounts
 * laden nicht mehrfach.
 */

import * as React from "react";
import { toast } from "@/components/ui/toast";
import { commandsRepo } from "@/services/database";
import { ttsService } from "@/services/tts";
import { useCommandsStore } from "@/stores/useCommandsStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useSongRequestStore } from "@/stores/useSongRequestStore";
import { useSoundsStore } from "@/stores/useSoundsStore";

let bootstrapped = false;

export function useSettingsBootstrap(dbReady: boolean): void {
  React.useEffect(() => {
    if (!dbReady || bootstrapped) return;
    bootstrapped = true;

    void (async () => {
      const settings = useSettingsStore.getState();
      if (settings.settings === null) {
        await settings.load(); // Lesefehler bleiben im Store sichtbar (error)
      }
      try {
        await commandsRepo.seedBuiltinsIfNeeded();
      } catch (err) {
        console.warn("[runtime] builtin commands could not be seeded:", err);
      }
      try {
        await ttsService.loadSettings();
      } catch (err) {
        // Sichtbar statt stiller Defaults (§06) — TTS arbeitet bis zur
        // Korrektur mit Referenz-Defaults, der Fehler bleibt bekannt.
        console.error("[runtime] TTS settings could not be loaded:", err);
        toast.error(
          `TTS: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      await Promise.all([
        useCommandsStore.getState().load(),
        useSoundsStore.getState().load(),
        useSongRequestStore.getState().load(),
      ]);
    })();
  }, [dbReady]);
}
