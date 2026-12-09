/**
 * ConfirmDialog + UnsavedChangesDialog (§08, Befund 11.11.).
 *
 * Warum geteilt: dieselbe Bestätigungsstruktur (kontrollierter Radix-Dialog,
 * max-w-sm, Abbrechen + Bestätigen mit busy-Sperre) war in CommandsPage,
 * ModerationPage, SoundboardPage, CommunityPage (2×) und backup-section je
 * einmal inline ausformuliert — sechs Kopien, die Fokus-Rückgabe und
 * Escape-Sperre jeweils selbst (oder gar nicht) regeln mussten.
 *
 * Für den Entwurfsverlust bei Navigation (tts-section.tsx hält TTS-Einstellungen
 * im lokalen useState, DashboardPage.tsx das Layout in `localLayout`; beide
 * werden beim Section-/Seitenwechsel unmountet) fehlt zusätzlich die
 * DREI-Aktionen-Variante Speichern / Verwerfen / Abbrechen — dafür ist
 * `UnsavedChangesDialog` da. Die Texte dafür lagen bereits ungenutzt in
 * `common.unsavedChangesTitle`, `common.unsavedChangesBody`, `common.discard`.
 *
 * Vertrag:
 * - Kontrolliert: `open` + `onOpenChange`, wie alle Radix-Dialoge im Projekt.
 * - `busy` sperrt ALLE Aktionen (auch Abbrechen/Escape/Overlay-Klick) — ein
 *   Dialog, der mitten im Speichern geschlossen wird, hinterlässt einen
 *   uneindeutigen Zustand.
 * - `onConfirm` darf ein Promise zurückgeben: dann führt der Dialog sein
 *   eigenes busy und schließt erst nach Auflösung. Bei Ablehnung bleibt er
 *   offen und gibt den Fehler an `onError` weiter (sonst console.error) —
 *   kein stiller Erfolg (§06).
 * - Fokus: beim Öffnen landet der Fokus auf ABBRECHEN, nicht auf der
 *   Bestätigung — Enter direkt nach dem Öffnen darf keine zerstörerische
 *   Aktion auslösen. Beim Schließen gibt Radix den Fokus an das zuvor
 *   fokussierte Element zurück.
 * - Keine hartkodierten UI-Strings: Titel/Labels kommen vom Aufrufer, der
 *   `t(...)` nutzt; UnsavedChangesDialog hat seine Default-Keys aus `common.*`.
 */

import * as React from "react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  confirmLabel: string;
  cancelLabel: string;
  /** Darf synchron oder als Promise sein — siehe Vertragskommentar der Datei. */
  onConfirm: () => void | Promise<void>;
  /** "destructive" für Löschen/Verwerfen, "default" für neutrale Bestätigungen. */
  variant?: "default" | "destructive";
  /**Extern verwaltetes busy (Bestandsmuster der Seiten) — wird mit dem internen ODER-verknüpft. */
  busy?: boolean;
  /** Nur nötig, wenn `onConfirm` ein Promise ist, das ablehnen kann. */
  onError?: (error: unknown) => void;
  className?: string;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  onConfirm,
  variant = "default",
  busy = false,
  onError,
  className,
}: ConfirmDialogProps): React.JSX.Element {
  const [internalBusy, setInternalBusy] = React.useState(false);
  const isBusy = busy || internalBusy;
  const cancelRef = React.useRef<HTMLButtonElement | null>(null);

  /** Promise-Erkennung: nur dann eigenes busy, sonst bleibt der Aufrufer zuständig. */
  const confirm = React.useCallback((): void => {
    if (isBusy) return; // Doppelklick-Sperre, zusätzlich zum disabled-Attribut.
    const result = onConfirm();
    if (!isThenable(result)) return;
    setInternalBusy(true);
    result.then(
      () => {
        setInternalBusy(false);
        onOpenChange(false);
      },
      (error: unknown) => {
        // Dialog bleibt offen: der Entwurf/die Auswahl ist nicht weg, und der
        // Aufrufer kann es erneut versuchen (§06 — kein stiller Misserfolg).
        setInternalBusy(false);
        if (onError) onError(error);
        else console.error("[ConfirmDialog] onConfirm abgelehnt:", error);
      },
    );
  }, [isBusy, onConfirm, onError, onOpenChange]);

  /** Abbruch während einer laufenden Aktion verhindern (Escape, Overlay, X). */
  const blockWhileBusy = React.useCallback(
    (event: { preventDefault(): void }): void => {
      if (isBusy) event.preventDefault();
    },
    [isBusy],
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && isBusy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        className={cn("max-w-sm", className)}
        onEscapeKeyDown={blockWhileBusy}
        onInteractOutside={blockWhileBusy}
        onOpenAutoFocus={(event) => {
          // Abbrechen statt Bestätigen vorfokussieren — siehe Dateikommentar.
          event.preventDefault();
          cancelRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        <DialogFooter>
          <Button ref={cancelRef} variant="ghost" disabled={isBusy} onClick={() => onOpenChange(false)}>
            {cancelLabel}
          </Button>
          <Button
            variant={variant === "destructive" ? "destructive" : "default"}
            busy={isBusy}
            onClick={confirm}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface UnsavedChangesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Speichern — darf async sein; der Dialog schließt erst nach Auflösung. */
  onSave: () => void | Promise<void>;
  /** Verwerfen: Navigation ohne Speichern freigeben. */
  onDiscard: () => void;
  busy?: boolean;
  onError?: (error: unknown) => void;
  /** Überschreibt die `common.unsavedChanges*`-Defaults (z. B. „Layout verwerfen?"). */
  title?: string;
  description?: string;
}

/**
 * Drei-Aktionen-Variante für ungespeicherte Entwürfe beim Verlassen einer
 * Section/Seite. Nutzt die vorhandenen `common.*`-Keys; eigene Texte sind
 * über `title`/`description` möglich.
 */
export function UnsavedChangesDialog({
  open,
  onOpenChange,
  onSave,
  onDiscard,
  busy = false,
  onError,
  title,
  description,
}: UnsavedChangesDialogProps): React.JSX.Element {
  const { t } = useI18n();
  const [internalBusy, setInternalBusy] = React.useState(false);
  const isBusy = busy || internalBusy;
  const cancelRef = React.useRef<HTMLButtonElement | null>(null);

  const save = React.useCallback((): void => {
    if (isBusy) return;
    const result = onSave();
    if (!isThenable(result)) return;
    setInternalBusy(true);
    result.then(
      () => {
        setInternalBusy(false);
        onOpenChange(false);
      },
      (error: unknown) => {
        setInternalBusy(false);
        if (onError) onError(error);
        else console.error("[UnsavedChangesDialog] onSave abgelehnt:", error);
      },
    );
  }, [isBusy, onSave, onError, onOpenChange]);

  const blockWhileBusy = React.useCallback(
    (event: { preventDefault(): void }): void => {
      if (isBusy) event.preventDefault();
    },
    [isBusy],
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && isBusy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        className="max-w-sm"
        onEscapeKeyDown={blockWhileBusy}
        onInteractOutside={blockWhileBusy}
        onOpenAutoFocus={(event) => {
          // Abbrechen vorfokussieren: weder Speichern noch Verwerfen darf die
          // Tastatur-Enter-Premiere bekommen — Verwerfen kostet den Entwurf.
          event.preventDefault();
          cancelRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title ?? t("common.unsavedChangesTitle")}</DialogTitle>
          <DialogDescription>{description ?? t("common.unsavedChangesBody")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button ref={cancelRef} variant="ghost" disabled={isBusy} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="outline" disabled={isBusy} onClick={onDiscard}>
            {t("common.discard")}
          </Button>
          <Button busy={isBusy} onClick={save}>
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Thenable-Test ohne `instanceof Promise` (funktioniert auch mit Polyfills). */
function isThenable(value: unknown): value is Promise<void> {
  return typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";
}
