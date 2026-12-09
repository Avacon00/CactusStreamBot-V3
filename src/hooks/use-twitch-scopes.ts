/**
 * Fehlende Twitch-Rechte (Scopes) früh erkennen: vergleicht die beim Verbinden gespeicherten Scopes
 * (`twitch.scopes`) mit den Rechten, die eine Funktion braucht. Ohne gespeicherte Liste (unbekannt)
 * bleibt das Ergebnis `null` — es wird nie ein fehlendes Recht behauptet, das nicht belegt ist.
 */

import * as React from "react";
import { settingsRepo } from "@/services/database/repositories/settings";
import { useConnectionStore } from "@/stores/useConnectionStore";

/** Rechte je Funktion (Quelle: `FEATURE_SCOPES` in `packages/contracts/src/twitch-events.ts`). */
export const SCOPES_CHAT_MODERATION = ["moderator:manage:chat_settings", "moderator:manage:announcements"] as const;
export const SCOPES_AUTOMOD_QUEUE = ["moderator:manage:automod"] as const;
export const SCOPES_SHOUTOUT_RAID = ["moderator:manage:shoutouts"] as const;

/** Reine Auswertung (testbar): `null` = Liste unbekannt, sonst die fehlenden Rechte. */
export function missingScopes(granted: unknown, required: readonly string[]): string[] | null {
  if (!Array.isArray(granted) || granted.length === 0) return null;
  const have = new Set(granted.filter((scope): scope is string => typeof scope === "string"));
  return required.filter((scope) => !have.has(scope));
}

/** Rechte des gespeicherten Tokens und woher es stammt: Generator-Tokens lassen sich nicht per Gerätecode erweitern. */
export interface TwitchTokenRights {
  /** `null` = unbekannt (nichts gespeichert). */
  granted: string[] | null;
  /** Das Token stammt von twitchtokengenerator.com. */
  fromGenerator: boolean;
}

/**
 * Die beim Verbinden gespeicherten Rechte (`twitch.scopes`) samt Herkunft des Tokens. Liest neu, sobald sich der
 * API-Zustand oder `refreshKey` ändert (z. B. nach einer erneuten Anmeldung mit mehr Rechten).
 */
export function useTwitchTokenRights(refreshKey: string = ""): TwitchTokenRights {
  const apiState = useConnectionStore((s) => s.twitch.api.state);
  const [rights, setRights] = React.useState<TwitchTokenRights>({ granted: null, fromGenerator: false });

  React.useEffect(() => {
    let cancelled = false;
    settingsRepo
      .getAll()
      .then((all) => {
        const stored = all["twitch.scopes"];
        const list = Array.isArray(stored) ? stored.filter((scope): scope is string => typeof scope === "string") : [];
        if (!cancelled) {
          setRights({ granted: list.length > 0 ? list : null, fromGenerator: all["twitch.tokenSource"] === "twitchtokengenerator" });
        }
      })
      .catch(() => {
        if (!cancelled) setRights({ granted: null, fromGenerator: false });
      });
    return () => {
      cancelled = true;
    };
  }, [apiState, refreshKey]);

  return rights;
}

export function useMissingTwitchScopes(required: readonly string[]): string[] | null {
  const { granted } = useTwitchTokenRights();
  return React.useMemo(() => missingScopes(granted, required), [granted, required]);
}
