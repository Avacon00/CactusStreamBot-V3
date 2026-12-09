/**
 * Chat-Eingabefeld im Dashboard-Chat-Widget (§16; V2: das `chat`-Widget war ein
 * ChatEmbed MIT Eingabe, rebuild/05-DASHBOARD-WIDGETS.md:8, und Plattformbefehle
 * liefen über das Chat-Eingabefeld, FUNKTIONSKATALOG_DE.md:82 ff.).
 *
 * Verhalten (bewusst schlicht, nichts Erfundenes):
 * - Der Versand einer Nachricht ist GENAU EIN `twitchChat.send` (ein PRIVMSG). Es gibt hier
 *   KEINEN unsichtbaren Puffer und KEINE Queue: drosselt Twitch
 *   (~20 Nachrichten/2 Minuten), antwortet der Provider mit einer NOTICE,
 *   die als Systemmeldung im Feed des Widgets erscheint
 *   (src/services/twitch/chat.ts, docs/SECURITY.md §7).
 * - Ohne offene Twitch-Chat-Verbindung ist das Feld deaktiviert. YouTube ist
 *   dafür irrelevant: geschrieben wird nur über den Twitch-Transport
 *   (chat:edit-Scope des Token-Kontos).
 * - Fehler erscheinen sichtbar neben dem Feld und die Eingabe BLEIBT stehen,
 *   damit sie wiederholbar ist; nach Erfolg wird das Feld geleert.
 *
 * Identität und SelbstEcho (dokumentierte Entscheidung, Befund 13.11.):
 * - Gesendet wird über das HINTERLEGTE Twitch-Konto (das Token aus
 *   Settings → Konten): bei einem Streamer-Token die Streamerin selbst, bei
 *   einem gesonderten Bot-Token der Bot — wählen kann das die App nicht.
 * - Der Bot bekommt jede selbst gesendete Nachricht über IRC zurück; weder
 *   chat.ts noch normalize.ts noch use-twitch filtern den eigenen Absender.
 * - Deshalb führt das Eingabefeld keine !-Befehle aus (kein !vote, keine
 *   Befehls-Policy). Passiert die Eingabe den Echo, entscheidet use-commands
 *   genau EINMAL — ein Built-in läuft nie doppelt.
 * - Schrägstrich-Befehle (/slow, /timeout …) führt Twitch aus dem Chat-Kanal
 *   nicht mehr aus: Die App ruft dafür die Helix-Funktion auf
 *   (services/twitch/slash-commands.ts). Nur `/me` geht als Nachricht raus.
 *   Was mit `/` beginnt und nicht verstanden wird, wird nie gesendet.
 * - Beim Tippen von `/` erscheint eine Vorschlagsliste; vor Befehlen mit
 *   Rückfrage (etwa /clear, /ban, /mod) fragt die App nach.
 */

import * as React from "react";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n";
import { containsUrl, shortenLinks } from "@/services/chat/shorten-links";
import { settingsRepo } from "@/services/database/repositories/settings";
import { twitchChat } from "@/services/twitch/chat";
import { missingScopes } from "@/services/twitch/scopes";
import {
  parseSlashInput,
  runSlashAction,
  slashCommandBeingTyped,
  suggestSlashCommands,
  type SlashCommand,
  type SlashInput,
} from "@/services/twitch/slash-commands";
import { useChatSettingsStore } from "@/stores/useChatSettingsStore";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { ChatSlashSuggestions, SLASH_LIST_ID, slashOptionId } from "./chat-slash-suggestions";
import { confirmationText, failureText, successText, usageLine } from "./chat-slash-texts";

/**
 * Obergrenze einer Chat-Nachricht. Dieselbe Grenze, die die Antwortvorlagen
 * kennen (core renderTemplate: maxOutputChars 500) — das Eingabefeld lässt
 * einfach nicht mehr zu, statt eine garantiert abgelehnte Zeile zu senden.
 */
const MAX_MESSAGE_CHARS = 500;
/** So lange bleibt eine Erfolgsmeldung stehen; Fehler und Auskünfte (Namenslisten) bleiben, bis weitergetippt wird. */
const DONE_VISIBLE_MS = 5000;

type SlashRun = Extract<SlashInput, { kind: "run" }>;

export function ChatComposer(): React.JSX.Element {
  const { t } = useI18n();
  const connected = useConnectionStore(
    (s) => s.twitch.chat.state === "connected",
  );
  const [draft, setDraft] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [note, setNote] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);
  const [done, setDone] = React.useState<{ text: string; keep: boolean } | null>(null);
  const [pending, setPending] = React.useState<SlashRun | null>(null);
  const [highlight, setHighlight] = React.useState(0);
  /** Mit Escape geschlossene Eingabe; beim Weitertippen öffnet die Liste wieder. */
  const [dismissed, setDismissed] = React.useState<string | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  const text = draft.trim();
  const suggestions = connected && dismissed !== draft ? suggestSlashCommands(draft) : [];
  const active = Math.min(highlight, suggestions.length - 1);
  const activeCommand = suggestions[active];
  const typing = slashCommandBeingTyped(draft);

  React.useEffect(() => {
    if (done === null || done.keep) return;
    const timer = setTimeout(() => setDone(null), DONE_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [done]);

  const change = (value: string): void => {
    setDraft(value);
    setHighlight(0);
    setDismissed(null);
    if (error !== null) setError(null);
    if (done?.keep) setDone(null);
  };

  const completion = (command: SlashCommand): string => `/${command.name}${command.hasArgs ? " " : ""}`;

  const pick = (command: SlashCommand): void => {
    change(completion(command));
    inputRef.current?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (activeCommand === undefined || event.nativeEvent.isComposing) return;
    const move = (step: number) => setHighlight((active + step + suggestions.length) % suggestions.length);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDismissed(draft);
    } else if (event.key === "Tab" && !event.shiftKey) {
      // Steht der Befehl schon vollständig da, wechselt Tab wie gewohnt den Fokus.
      if (completion(activeCommand) === draft) return;
      event.preventDefault();
      pick(activeCommand);
    } else if (event.key === "Enter") {
      // Enter sendet nur einen vollständig getippten Befehl, der ohne Angaben gültig ist.
      const complete = draft.toLowerCase() === `/${activeCommand.name}` && parseSlashInput(draft).kind === "run";
      if (complete) return;
      event.preventDefault();
      pick(activeCommand);
    }
  };

  const execute = async ({ command, action }: SlashRun): Promise<void> => {
    const submitted = draft;
    setSending(true);
    setError(null);
    setNote(null);
    setDone(null);
    try {
      // Vorher prüfen: Ein fehlendes Recht beantwortet Twitch mit 401, und darauf würde die App das Token erneuern.
      const missing = command.scopes.length === 0 ? [] : await missingScopes(command.scopes);
      if (missing !== null && missing.length > 0) {
        setError(t("dashboard.chat.slash.missingScope", { scope: missing.join(", ") }));
        return;
      }
      const result = await runSlashAction(action);
      if (result.chatSettings) useChatSettingsStore.setState({ settings: result.chatSettings });
      // Was während der Ausführung neu getippt wurde, bleibt stehen.
      setDraft((current) => (current === submitted ? "" : current));
      setDone(successText(command.name, action, result, t));
    } catch (err) {
      setError(failureText(command.name, err, t));
    } finally {
      setSending(false);
    }
  };

  /**
   * Links kürzen (is.gd), aber nur wenn der Nutzer es eingeschaltet hat und die Nachricht einen Link
   * enthält. Slash-Befehle gehen unverändert an Twitch. Ein Fehlschlag lässt den Originallink stehen.
   */
  const prepare = async (input: string): Promise<{ outgoing: string; failed: number }> => {
    if (input.startsWith("/") || !containsUrl(input)) return { outgoing: input, failed: 0 };
    let enabled = false;
    try {
      enabled = (await settingsRepo.getAll())["chat.shortenLinks"] === true;
    } catch {
      enabled = false; // Lesefehler: nichts an Dritte schicken
    }
    if (!enabled) return { outgoing: input, failed: 0 };
    const result = await shortenLinks(input);
    return { outgoing: result.text, failed: result.failed };
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    // Zweite Verteidigungslinie: In beiden Fällen ist das Feld bereits
    // deaktiviert (Knopf wie Eingabe), ein Submit kommt darüber nicht zustande.
    if (!connected || text === "" || sending) return;
    // Eine neue Eingabe beendet die Meldung zur vorigen, auch wenn erst noch nachgefragt wird.
    setDone(null);
    const slash = parseSlashInput(text);
    if (slash.kind === "run") {
      if (slash.command.confirm) setPending(slash);
      else await execute(slash);
      return;
    }
    if (slash.kind !== "chat") {
      setError(
        slash.kind === "usage"
          ? t("dashboard.chat.slash.usage", { usage: usageLine(slash.name, t) })
          : t(`dashboard.chat.slash.${slash.kind}`, { name: slash.name }),
      );
      return;
    }
    setSending(true);
    setNote(null);
    let failedLinks = 0;
    try {
      const { outgoing, failed } = await prepare(text);
      failedLinks = failed;
      twitchChat.send(outgoing, { manual: true });
    } catch (err) {
      // send() wirft, wenn der Socket nicht offen ist. Eingabe behalten —
      // der Nutzer kann erneut senden, sobald die Verbindung wieder steht.
      setError(
        t("dashboard.chat.sendFailed", {
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      setSending(false);
      return;
    }
    setSending(false);
    setDraft("");
    setError(null);
    if (failedLinks > 0) setNote(t("dashboard.chat.shortenFailed"));
  };

  const confirm = confirmationText(pending?.action, t);

  return (
    <>
      <form className="mt-2 space-y-1" onSubmit={(event) => void submit(event)}>
        <div className="relative flex items-center gap-2">
          {activeCommand !== undefined ? (
            <ChatSlashSuggestions commands={suggestions} active={active} onHover={setHighlight} onPick={pick} />
          ) : null}
          <Input
            ref={inputRef}
            value={draft}
            onChange={(event) => change(event.target.value)}
            onKeyDown={onKeyDown}
            onBlur={() => setDismissed(draft)}
            onFocus={() => setDismissed(null)}
            maxLength={MAX_MESSAGE_CHARS}
            disabled={!connected}
            invalid={error !== null}
            autoComplete="off"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={activeCommand !== undefined}
            aria-controls={activeCommand !== undefined ? SLASH_LIST_ID : undefined}
            aria-activedescendant={activeCommand !== undefined ? slashOptionId(activeCommand.name) : undefined}
            aria-label={t("dashboard.chat.composerLabel")}
            aria-invalid={error !== null || undefined}
            aria-describedby="chat-composer-hint"
            placeholder={t("dashboard.chat.placeholder")}
          />
          <Button
            type="submit"
            disabled={!connected || text === "" || sending}
            aria-label={t("dashboard.chat.send")}
          >
            <Send aria-hidden="true" className="size-4" />
            {t("dashboard.chat.send")}
          </Button>
        </div>
        {typing !== null ? (
          <p className="text-caption text-muted-foreground">
            {usageLine(typing.name, t)} — {t(`dashboard.chat.slash.commands.${typing.name}.description`)}
          </p>
        ) : null}
        <p id="chat-composer-hint" className="text-meta text-muted-foreground">
          {connected
            ? t("dashboard.chat.identityHint")
            : t("dashboard.chat.disabledHint")}
        </p>
        {draft !== "" && text === "" ? (
          // Sichtbare Rückmeldung statt stiller Tastensperre: der Knopf ist bei
          // Nichts-als-Leerzeichen deaktiviert, ohne Erklärung wäre das ratsellos.
          <p className="text-caption text-muted-foreground" role="status">
            {t("dashboard.chat.emptyInput")}
          </p>
        ) : null}
        {note !== null ? (
          <p className="text-caption text-muted-foreground" role="status">{note}</p>
        ) : null}
        {done !== null ? (
          <p className="text-caption text-muted-foreground break-ids" role="status">{done.text}</p>
        ) : null}
        {error !== null ? (
          <p
            className="text-caption text-destructive-text break-ids"
            role="alert"
          >
            {error}
          </p>
        ) : null}
      </form>
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title={confirm.title}
        description={confirm.description}
        confirmLabel={confirm.label}
        cancelLabel={t("common.cancel")}
        variant="destructive"
        onConfirm={() => {
          const run = pending;
          setPending(null);
          if (run !== null) void execute(run);
        }}
      />
    </>
  );
}
