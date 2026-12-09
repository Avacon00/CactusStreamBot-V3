/**
 * Rückprüfung nach dem Schreiben einer Browserquelle. Verglichen werden die WIRKSAMEN Werte: was OBS für die
 * Quelle gespeichert hat, sonst der OBS-Standard. Ein fehlender oder anderer Wert ist ein Fehler, kein Erfolg.
 */

import { obsClient } from "./client";

/** `unconfirmed` trägt den Quellennamen; die Oberfläche übersetzt anhand dieses Felds. */
export type UnconfirmedSourceError = Error & { unconfirmed: string };

export async function verifyBrowserSettings(name: string, expected: Record<string, unknown>): Promise<void> {
  const result = await obsClient.request("GetInputSettings", { inputName: name });
  const actual = (result.inputSettings ?? {}) as Record<string, unknown>;
  const entries = Object.entries(expected);
  const needsDefaults = entries.some(([key]) => !Object.hasOwn(actual, key));
  const defaults = needsDefaults
    ? (await obsClient.request("GetInputDefaultSettings", { inputKind: "browser_source" })).defaultInputSettings
    : undefined;
  const effective = { ...(defaults as Record<string, unknown> | undefined), ...actual };
  if (entries.some(([key, value]) => effective[key] !== value)) {
    throw Object.assign(new Error("OBS did not confirm the browser source settings"), { unconfirmed: name });
  }
}
