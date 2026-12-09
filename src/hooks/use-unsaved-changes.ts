/**
 * Ungespeicherte-Änderungen-Guard (§06): Solange der Settings-Entwurf dirty
 * ist, verlangt das Fenster vor dem Schließen/Neuladen eine Bestätigung —
 * der Entwurf geht nicht still verloren. Der Toast-Hinweis „Erfolg" kommt
 * erst nach Persistenz (useSettingsStore.save) — dieser Guard ist das
 * Sicherheitsnetz für den Abbruch davor.
 *
 * Hinweis: Moderne Browser/Webviews ignorieren eigenen Bestätigungstext;
 * `returnValue` muss nur gesetzt sein (Chromium-Verhalten). In Tauri wirkt
 * beforeunload je nach Webview ebenfalls — versprochen wird nichts (§07),
 * der Autosave (use-autosave) ist die zweite, verlässlichere Stufe.
 */

import * as React from "react";
import { isAnyUnsavedDirty } from "@/stores/useUnsavedStore";

export function useUnsavedChangesGuard(): void {
  React.useEffect(() => {
    const handler = (event: BeforeUnloadEvent): void => {
      // Zustand zum Ereigniszeitpunkt lesen (kein Re-Subscribe bei isDirty).
      if (isAnyUnsavedDirty()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);
}
