/**
 * useCloseLifecycle (§176 / Welle 12): Schließ-Politik des Fensters im Renderer.
 *
 * Rust fängt das Schließen-Symbol ab, emittiert `APP_CLOSE_EVENT` (mit
 * `trayAvailable`) und wartet 3 s auf `app_hide`/`app_quit`; danach greift ein
 * Rust-Fallback (ausblenden, wenn ein Tray existiert, sonst beenden). Der
 * Renderer entscheidet ALSO aktiv und nimmt Rust den Fallback weg — deshalb:
 *
 * - Die Entscheidung ist eine REINE Funktion (`decideCloseAction`) und damit
 *   ohne Tauri/DB testbar. Regelvorrang ist Teil des Vertrags: ein dirty
 *   Settings-Entwurf fragt IMMER — ein Schließen darf den Entwurf nicht still
 *   verlieren lassen (§06).
 * - Die persistierte Politik wird BEIM EVENT über `settingsRepo` gelesen und
 *   nicht beim Mount gecacht: eine geänderte Wahl wirkt sofort, ohne Neustart.
 *   Unbekannte/fehlende Werte fallen auf `DEFAULT_CLOSE_BEHAVIOR` ("ask")
 *   zurück — die sichere Richtung, aus einem Defekt wird nie eine automatische
 *   Aktion abgeleitet (§06).
 * - Automatische Aktionen rufen sofort `app_hide`/`app_quit`; ein Fehler daraus
 *   wird getoastet und nicht geschluckt (§08: Fehler sichtbar + wiederholbar).
 * - "ask" hebt den Steuerstate für `CloseAppDialog` (components/layout) an;
 *   `useAppRuntime` reicht ihn nach oben, App rendert den Dialog auf Fenster-Ebene.
 * - EIN Schließen-Vorgang wird genau EINMAL beantwortet — Rust meldet dieselbe
 *   Anfrage zweimal, siehe `CLOSE_CYCLE_DEDUPE_MS`.
 * - Außerhalb von Tauri (Vitest/jsdom, Vite-dev im Browser) ist der Hook
 *   harmlos: die Listener-Registrierung scheitert still — kein Crash, kein
 *   Fehlerton beim Start.
 */

import * as React from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  APP_CLOSE_EVENT,
  DEFAULT_CLOSE_BEHAVIOR,
  isCloseBehavior,
  type AppCloseRequested,
  type CloseBehavior,
} from "@cactus/contracts";
import { toast } from "@/components/ui/toast";
import { settingsRepo } from "@/services/database/repositories/settings";
import { ipc } from "@/services/ipc";
import { isAnyUnsavedDirty } from "@/stores/useUnsavedStore";
import { useI18n } from "@/i18n";

/** Settings-Key der Schließ-Politik (Literal wie in useSettingsStore, §10-Registry). */
export const CLOSE_BEHAVIOR_SETTINGS_KEY = "app.closeBehavior";

/**
 * Idempotenz-Fenster für EINE Schließen-Anfrage. BITTE LESEN, BEVOR DER RETRY
 * „WEGGERÄUMT" WIRD:
 *
 * Rust emittiert `app://close-requested` pro Klick aufs Schließen-Symbol
 * ZWEIMAL — einmal sofort und erneut nach 1,5 s
 * (`src-tauri/src/app/lifecycle.rs`). Der Retry ist keine Double-Broadcast und
 * kein Bug: `emit` ist fire-and-forget ohne Queue, und ob der Renderer-Listener
 * in dem Moment schon registriert ist, kann Rust nicht prüfen
 * (`has_js_listener` ist pub(crate) und damit nicht Teil des Contracts). Ohne
 * Retry endet ein Schließen-Klick während des React-Mounts still in einem
 * versteckten Fenster ohne jede Frage.
 *
 * Der Zyklus wird deshalb über ZWEI Sperren beantwortet, die sich ergänzen:
 * - `askedRef` (Zustand): solange die Frage auf dem Bildschirm steht, öffnet
 *   nichts sie ein zweites Mal, und es wird weder entschieden noch getoastet.
 * - `cycleRef` (Fenster ab DER ERSTEN Meldung): deckt die Fälle ab, in denen
 *   der Zustand schon wieder frei ist, der Retry aber noch kommt — answered
 *   heißt nicht abgelaufen. Ohne dieses Fenster würde z. B. ein Abbruch nach
 *   1 s die Frage durch den Retry bei 1,5 s einfach wieder aufschiessen, und
 *   ein `app_hide` würde ein zweites Mal gesendet.
 *
 * Länge: länger als Rusts Retry (1,5 s) und kürzer als Rusts
 * Entscheidungsfrist (3 s) — die 1,5-s-Meldung fällt ins Fenster, ein echter
 * zweiter Schließen-Klick danach ist eine neue Anfrage. Kein Dauer-Latch:
 * nach einem erfolgreichen Ausblenden wäre der nächste Klick sonst für immer
 * taub. Die Zahl ist an die Rust-Timings gekoppelt (Kommentar dort likewise).
 */
export const CLOSE_CYCLE_DEDUPE_MS = 2000;

/** Was tut der Renderer, nachdem das Schließen-Symbol geklickt wurde? */
export type CloseAction = "hide" | "quit" | "ask";

export interface CloseDecisionInput {
  /** Rust meldet das wirkliche Vorhandensein eines Trays — ohne Tray ist "hide" eine Sackgasse. */
  trayAvailable: boolean;
  /** Persistierte Politik, schon auf den gültigen Wertebereich reduziert. */
  behavior: CloseBehavior;
  /** Settings-Entwurf noch nicht gespeichert. */
  isDirty: boolean;
}

/**
 * Entscheidungsregel:
 * 1. `isDirty` → IMMER "ask".
 * 2. behavior "quit" → "quit".
 * 3. behavior "tray" UND trayAvailable → "hide"; "tray" OHNE Tray → "ask"
 *    (ehrlicher Zustand: ausblenden wäre unerreichbar, beenden unerwünscht).
 * 4. sonst ("ask") → "ask".
 */
export function decideCloseAction(input: CloseDecisionInput): CloseAction {
  if (input.isDirty) return "ask";
  if (input.behavior === "quit") return "quit";
  if (input.behavior === "tray") return input.trayAvailable ? "hide" : "ask";
  return "ask";
}

/**
 * Liest die Politik aus der DB (nicht aus dem Draft-Store — der kann dirty und
 * damit noch nicht verbindlich gewählt sein). Lesefehler/Unbekanntes → "ask".
 */
async function readCloseBehavior(): Promise<CloseBehavior> {
  let stored: unknown;
  try {
    const all = await settingsRepo.getAll();
    stored = all[CLOSE_BEHAVIOR_SETTINGS_KEY];
  } catch {
    // §06: ein Lesefehler erfindet keine Politik — nachfragen ist die sichere Richtung.
    return DEFAULT_CLOSE_BEHAVIOR;
  }
  return isCloseBehavior(stored) ? stored : DEFAULT_CLOSE_BEHAVIOR;
}

/**
 * Führt `app_hide`/`app_quit`/`app_close_ack` aus und gibt true zurück, wenn
 * Rust die Aktion angenommen hat. Ein Fehler wird sichtbar getoastet statt
 * stillgeschluckt, aber nicht erneut geworfen — der Dialog baut auf dem
 * Rückgabewert auf.
 */
export async function requestCloseCommand(
  command: "app_hide" | "app_quit" | "app_close_ack",
  errorLabel: string,
): Promise<boolean> {
  try {
    await ipc(command);
    return true;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    toast.error(detail ? `${errorLabel}: ${detail}` : errorLabel);
    return false;
  }
}

/** Steuerstate für `CloseAppDialog` — aus `useAppRuntime` nach oben gereicht. */
export interface CloseRequestState {
  open: boolean;
  trayAvailable: boolean;
  isDirty: boolean;
  onOpenChange: (open: boolean) => void;
}

export function useCloseLifecycle(): CloseRequestState {
  const { t } = useI18n();
  const [request, setRequest] = React.useState<{ trayAvailable: boolean; isDirty: boolean } | null>(null);

  /**
   * Der Listener lebt dauerhaft (leerer Abhängigkeits-Array) und darf bei einem
   * Sprachwechsel NICHT neu registriert werden — zwei registrierte Handler
   * würden ein doppeltes `app_hide` auslösen. Texte daher über ein Ref lesen.
   */
  const errorLabelRef = React.useRef(t);
  React.useEffect(() => {
    errorLabelRef.current = t;
  }, [t]);

  /**
   * AKTUELLER STAND beim Ereignis, nie aus dem Render-Closure: ein `[]`-Effect
   * sähe `request === null` für alle Ewigkeit und würde den Retry als neue
   * Anfrage behandeln (dasselbe Muster, das use-autosave/use-commands über
   * Modul-Refs lösen). `askedRef` = Frage sichtbar, `cycleRef` = diese Anfrage
   * wird beantwortet (läuft oder ist schon beantwortet).
   */
  const askedRef = React.useRef(false);
  const cycleRef = React.useRef<{ timer: ReturnType<typeof setTimeout> } | null>(null);

  React.useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | null = null;

    /** Zyklus beenden: Timer weg, Sperre frei — IDEMPOTENT aufrufbar. */
    const endCycle = (): void => {
      const cycle = cycleRef.current;
      if (cycle !== null) clearTimeout(cycle.timer);
      cycleRef.current = null;
    };

    /**
     * Reserviert den Zyklus SYNCHRON, vor dem ersten await: zwei Meldungen
     * derselben Anfrage dürfen nicht beide durch die Schleuse, während die
     * erste noch die Politik liest.
     */
    const beginCycle = (): void => {
      endCycle();
      cycleRef.current = { timer: setTimeout(endCycle, CLOSE_CYCLE_DEDUPE_MS) };
    };

    const handle = async (payload: AppCloseRequested): Promise<void> => {
      // Idempotenz-Schleuse (siehe CLOSE_CYCLE_DEDUPE_MS): Retry, Doppel-Meldung
      // und jede Meldung innerhalb eines Zyklus → nichts tun. Kein zweites
      // Entscheiden, kein zweiter Toast, kein zweiter Invoke.
      if (askedRef.current || cycleRef.current !== null) return;
      beginCycle();

      // Robust gegen ein unvollständiges Payload-Feld: ohne bestätigten Tray
      // gilt „nicht vorhanden" — die zurückhaltende Richtung (§06).
      const trayAvailable = payload?.trayAvailable === true;
      try {
        const behavior = await readCloseBehavior();
        // Store-Zustand beim EREIGNIS lesen (wie use-unsaved-changes), nicht
        // aus einem Closure-Wert von früher.
        const isDirty = isAnyUnsavedDirty();
        const action = decideCloseAction({ trayAvailable, behavior, isDirty });

        if (action === "ask") {
          askedRef.current = true;
          setRequest({ trayAvailable, isDirty });
          // Rust die offene Anfrage absegnen, sonst entscheidet der
          // 3-Sekunden-Fallback (ausblenden bzw. beenden), während die Frage
          // noch auf dem Bildschirm steht — „Abbrechen" wäre wirkungslos.
          await requestCloseCommand(
            "app_close_ack",
            errorLabelRef.current("app.close.commandFailed"),
          );
          return;
        }
        await requestCloseCommand(
          action === "hide" ? "app_hide" : "app_quit",
          errorLabelRef.current("app.close.commandFailed"),
        );
      } catch (err) {
        // Unerwartetes (Store/Toast): kein Zyklus, der für immer blockiert,
        // und kein stiller Defekt (§08).
        endCycle();
        toast.error(err instanceof Error ? err.message : String(err));
      }
    };

    try {
      void listen<AppCloseRequested>(APP_CLOSE_EVENT, (event) => {
        void handle(event.payload).catch(() => undefined);
      })
        .then((fn) => {
          // Zwischen Mount und Resolve kann der Hook schon ausgehängt sein.
          if (disposed) fn();
          else unlisten = fn;
        })
        .catch(() => {
          // Kein Tauri-Kern (Vitest/jsdom, Vite-dev im Browser): der Hook bleibt
          // harmlos — kein Crash und kein Fehlerton beim Start.
        });
    } catch {
      // Gleiches gilt für einen synchronen Registrierungsfehler.
    }

    return () => {
      disposed = true;
      unlisten?.();
      // Timer darf keinen Detach-Überrest hinterlassen (jsdom-Tests, Hot Reload).
      endCycle();
      askedRef.current = false;
    };
  }, []);

  const onOpenChange = React.useCallback((open: boolean): void => {
    if (open) return; // Öffnen ist allein Sache des Listeners.
    // Sperre ZUERST fallen lassen, dann der State — aber das Zyklus-Fenster
    // bleibt bis zu seiner Laufzeit bestehen: sonst würde der 1,5-s-Retry eine
    // gerade abgebrochene Frage sofort wieder aufschießen.
    askedRef.current = false;
    setRequest(null);
  }, []);

  return {
    open: request !== null,
    trayAvailable: request?.trayAvailable ?? false,
    isDirty: request?.isDirty ?? false,
    onOpenChange,
  };
}
