/**
 * StorageHealthPanel (§06/§26, Befund 11.11.): macht verloren gegangene
 * Sekundär-Schreibvorgänge sichtbar.
 *
 * Mehrere Pfade behandeln DB-Fehler bewusst als nicht-tödlich (TTS-Historie,
 * Recap-Events, channelId-Nachpersistenz, Backup-Anzeigedaten) und loggen sie
 * per `console.warn`. Für den Nutzer waren sie damit unsichtbar — wiederholter
 * Datenverlust (volle Platte, gelockte DB, defekte Migration) fiel nie auf.
 *
 * Ehrlichkeit (§06/§03):
 * - Bei 0 Verlusten eine positive, aber BELEGTE Aussage — bezogen auf diese
 *   Sitzung, weil der Zähler mit dem App-Start beginnt. Keine Behauptung über
 *   die Gesundheit der Datenbank insgesamt.
 * - Die Meldungen stammen unverändert aus den DB-Fehlern; es wird keine Ursache
 *   erfunden oder interpretiert.
 * - Der Ringpuffer des Services ist begrenzt: wenn weniger Einträge vorliegen
 *   als gezählt wurden, wird das ausgesprochen statt verschwiegen.
 */

import * as React from "react";
import { formatDateTime, formatNumber } from "@cactus/core";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useI18n } from "@/i18n";
import {
  getStorageHealth,
  subscribeStorageHealth,
  type StorageHealthSnapshot,
} from "@/services/database/storage-health";
import { useUiStore } from "@/stores/useUiStore";

export function StorageHealthPanel(): React.JSX.Element {
  const { t, lang } = useI18n();
  const streamerMode = useUiStore((s) => s.streamerMode);
  const [storage, setStorage] = React.useState<StorageHealthSnapshot>(() => getStorageHealth());

  React.useEffect(() => {
    // subscribeStorageHealth liefert den ersten Snapshot synchron und gibt die
    // Unsubscribe-Funktion zurück — als Effect-Rückgabe ist das Abo exakt
    // einmal aktiv und wird beim Unmount gelöst (kein setState danach, kein
    // Doppel-Abo durch StrictMode-Remount).
    return subscribeStorageHealth(setStorage);
  }, []);

  const truncated = storage.recent.length < storage.total;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("settings.supportPage.storageHealthTitle")}</CardTitle>
        <CardDescription>{t("settings.supportPage.storageHealthHint")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {storage.total === 0 ? (
          <Alert variant="success">{t("settings.supportPage.storageHealthNone")}</Alert>
        ) : (
          <>
            <Alert variant="warning">
              {t("settings.supportPage.storageHealthTotal", { count: formatNumber(storage.total, lang) })}
              {truncated
                ? ` ${t("settings.supportPage.storageHealthTruncated", {
                    shown: formatNumber(storage.recent.length, lang),
                  })}`
                : ""}
            </Alert>
            <p className="text-meta text-muted-foreground">{t("settings.supportPage.storageHealthRecent")}</p>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {/* Der Ringpuffer hält „neueste zuletzt" — für die Anzeige umdrehen. */}
              {[...storage.recent].reverse().map((failure, index) => (
                <li key={`${failure.atMs}-${failure.scope}-${index}`} className="px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-meta text-muted-foreground">{formatDateTime(failure.atMs, lang)}</span>
                    <code className="rounded bg-secondary px-1 py-0.5 text-tech break-ids">{failure.scope}</code>
                  </div>
                  {/* Im Streamer-Modus maskiert: SQLite-Meldungen können absolute
                      Pfade samt Benutzername enthalten, und die Support-Section
                      maskiert Pfade bereits genauso. Der Scope bleibt sichtbar —
                      das ist eine feste Tabelle.Operation-Kennung. */}
                  <p className="mt-0.5 text-caption break-ids" title={streamerMode ? undefined : failure.message}>
                    {streamerMode ? "••••" : failure.message}
                  </p>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
