/**
 * CloseAppDialog (§176 / Welle 12): Beenden-Dialog bei `ask`.
 *
 * Kontrolliert wie alle Radix-Dialoge im Projekt: `open` + `onOpenChange` kommen
 * aus `useCloseLifecycle` (über `useAppRuntime` → App). Der Dialog führt die
 * gewählte Aktion SELBST aus — über `ipc("app_hide" | "app_quit")` und
 * persistiert ein „Nicht mehr fragen" direkt über `settingsRepo`.
 *
 * Warum nicht über den Settings-Store: der hält einen DRAFT (§06). Diesen
 * Entwurf jetzt mitzuspeichern wäre eine ungefragte Nebenwirkung — und ein
 * fehlerhafter Entwurf würde die Politik gleich mitreißen. Nur der einzelne,
 * registrierte Politik-Key darf landen (§10).
 *
 * - `trayAvailable=false` (Linux ohne AppIndicator, Headless): die Tray-Aktion
 *   wird gar nicht erst angeboten — ausblenden wäre unerreichbar (§06). Der
 *   Text sagt dann auch nicht, dass etwas „im Tray weiterläuft".
 * - Erfolg erst nach Bestätigung durch Rust: `requestCloseCommand` toastet den
 *   Fehler und der Dialog bleibt offen (§08: sichtbar + wiederholbar, kein
 *   stiller Misserfolg).
 * - Fokus beim Öffnen liegt auf ABBRECHEN, busy sperrt alle Aktionen samt
 *   Escape/Overlay — Mustereigenschaften der geteilten Bestätigungsdialoge.
 * - Rust meldet dieselbe Schließen-Anfrage nach 1,5 s erneut (`emit` ist
 *   fire-and-forget, Listener-Status für Rust nicht prüfbar). Ist der Dialog
 *   beantwortet, ist die Frage nicht mehr offen — der Retry würde sie wieder
 *   aufschießen, wenn der Hook nicht zusätzlich pro Zyklus ein Idempotenz-
 *   Fenster hätte (`CLOSE_CYCLE_DEDUPE_MS` in hooks/use-close-lifecycle.ts).
 *   Deshalb gibt der Dialog einen Zyklus nie selbst frei, er ruft nur
 *   `onOpenChange(false)`.
 */

import * as React from "react";
import type { CloseBehavior } from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldLabel } from "@/components/ui/field";
import { toast } from "@/components/ui/toast";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { settingsRepo } from "@/services/database/repositories/settings";
import {
  CLOSE_BEHAVIOR_SETTINGS_KEY,
  requestCloseCommand,
} from "@/hooks/use-close-lifecycle";
import { useI18n } from "@/i18n";

export interface CloseAppDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Rust meldet, ob ein Tray wirklich erreichbar ist — ohne Tray keine Ausblend-Aktion. */
  trayAvailable: boolean;
  /** Settings-Entwurf offen → sichtbarer Verlust-Hinweis vor jeder Aktion. */
  isDirty: boolean;
}

export function CloseAppDialog({
  open,
  onOpenChange,
  trayAvailable,
  isDirty,
}: CloseAppDialogProps): React.JSX.Element {
  const { t } = useI18n();
  const [remember, setRemember] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const cancelRef = React.useRef<HTMLButtonElement | null>(null);

  // Jede Anfrage ist eine neue Entscheidung: Abhaken und busy-Zustand dürfen
  // nicht in die nächste Anfrage hinübergeschleppt werden.
  React.useEffect(() => {
    if (!open) {
      setRemember(false);
      setBusy(false);
    }
  }, [open]);

  const blockWhileBusy = React.useCallback(
    (event: { preventDefault(): void }): void => {
      if (busy) event.preventDefault();
    },
    [busy],
  );

  /**
   * Wählt aus: optional die Politik persistieren, dann Rust die Aktion senden.
   * Persistenzfehler hindern die gewählte Aktion nicht — sonst bliebe der
   * Nutzer mit einer abgelehnten, aber klar gewünschten Aktion stehen.
   */
  const run = async (behavior: CloseBehavior, command: "app_hide" | "app_quit"): Promise<void> => {
    if (busy) return; // Doppelklick-Sperre, zusätzlich zum disabled-Attribut.
    setBusy(true);
    try {
      if (remember) {
        try {
          await settingsRepo.set(CLOSE_BEHAVIOR_SETTINGS_KEY, behavior);
        } catch (err) {
          toast.error(
            `${t("app.close.persistFailed")}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      if (await requestCloseCommand(command, t("app.close.commandFailed"))) {
        onOpenChange(false);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        className={trayAvailable ? undefined : "max-w-sm"}
        onEscapeKeyDown={blockWhileBusy}
        onInteractOutside={blockWhileBusy}
        onOpenAutoFocus={(event) => {
          // Weder Ausblenden noch Beenden bekommt die Enter-Premiere (§08).
          event.preventDefault();
          cancelRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("app.close.title")}</DialogTitle>
          <DialogDescription>
            {trayAvailable ? t("app.close.body") : t("app.close.bodyNoTray")}
          </DialogDescription>
        </DialogHeader>

        {isDirty ? <Alert variant="warning">{t("app.close.dirtyWarning")}</Alert> : null}

        <div className="flex items-center gap-2">
          <Checkbox
            id="close-remember"
            checked={remember}
            disabled={busy}
            onCheckedChange={(checked) => setRemember(checked === true)}
          />
          <FieldLabel htmlFor="close-remember" className="cursor-pointer">
            {t("app.close.remember")}
          </FieldLabel>
        </div>

        <DialogFooter className="flex-wrap">
          <Button ref={cancelRef} variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="destructive" busy={busy} onClick={() => void run("quit", "app_quit")}>
            {t("app.close.quit")}
          </Button>
          {/* Ohne erreichbaren Tray gibt es keine Ausblend-Aktion anzubieten. */}
          {trayAvailable ? (
            <Button busy={busy} onClick={() => void run("tray", "app_hide")}>
              {t("app.close.hide")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
