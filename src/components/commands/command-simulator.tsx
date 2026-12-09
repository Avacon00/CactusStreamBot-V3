/**
 * Chat-Befehl-Simulator (Redesign v3, Prototyp „Chat-Befehl Simulator").
 * Läuft komplett lokal: dieselbe Vorlagen-Ersetzung wie die Befehls-Laufzeit
 * (`renderTemplate` aus @cactus/core), aber mit frei wählbaren Testwerten.
 * Es wird nichts gesendet und kein Zähler verändert. Variablen, die nur live
 * bekannt sind (uptime, viewers, game, title, points …), bleiben wie in der
 * echten Ausgabe stehen, solange hier kein Wert dafür vorliegt.
 */

import * as React from "react";
import { Play } from "lucide-react";
import { renderTemplate } from "@cactus/core";
import { Button } from "@/components/ui/button";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { Input } from "@/components/ui/input";
import { runtimeStringsFor } from "@/hooks/runtime-strings";
import { useI18n } from "@/i18n";
import type { CommandWithTimer } from "@cactus/contracts";

interface SimLine {
  id: number;
  author: string;
  text: string;
  bot: boolean;
}

export function CommandSimulator({
  commands,
}: {
  commands: CommandWithTimer[];
}): React.JSX.Element {
  const { t, lang } = useI18n();
  const [selectedId, setSelectedId] = React.useState<string>("");
  const [user, setUser] = React.useState("PixelFuchs");
  const [message, setMessage] = React.useState("");
  const [lines, setLines] = React.useState<SimLine[]>([]);
  const counter = React.useRef(0);

  const selected =
    commands.find((c) => c.id === selectedId) ?? commands[0] ?? null;

  const run = (): void => {
    if (!selected) return;
    const strings = runtimeStringsFor(lang);
    const template = selected.response
      .replaceAll("{coinflip}", strings.builtinCoinflipHeads())
      .replaceAll("{top}", "1. PixelFuchs (120)")
      .replaceAll("{followage}", strings.followageText(0, 0, 3));
    const reply = renderTemplate(template, {
      user: user.trim() || "PixelFuchs",
      channel: "deinkanal",
      count: selected.count + 1,
      text: message.trim(),
      command: selected.name,
    });
    const typed = `${selected.name}${message.trim() ? ` ${message.trim()}` : ""}`;
    setLines((prev) => [
      ...prev.slice(-19),
      {
        id: ++counter.current,
        author: user.trim() || "PixelFuchs",
        text: typed,
        bot: false,
      },
      { id: ++counter.current, author: "CactusBot", text: reply, bot: true },
    ]);
  };

  if (commands.length === 0) {
    // Die Karte mit Überschrift bleibt auch ohne Befehle sichtbar (Prototyp); der Hinweis steht darin.
    return (
      <CollapsibleSection
        id="cmd-sim"
        tint="blau"
        title={t("commands.simulator.title")}
        subtitle={t("commands.simulator.hint")}
      >
        <p className="text-muted-foreground">{t("commands.simulator.empty")}</p>
      </CollapsibleSection>
    );
  }

  return (
    <CollapsibleSection
      id="cmd-sim"
      tint="blau"
      title={t("commands.simulator.title")}
      subtitle={t("commands.simulator.hint")}
    >
      <div className="grid gap-5">
        <div className="space-y-3">
          <div className="space-y-1.5">
            <span id="sim-command-label" className="text-sm font-semibold">
              {t("commands.simulator.command")}
            </span>
            {/* Auswahl als Chips wie im Prototyp; bei vielen Befehlen scrollt die Liste. */}
            <div
              role="radiogroup"
              aria-labelledby="sim-command-label"
              className="flex max-h-28 flex-wrap gap-2 overflow-y-auto pr-1"
            >
              {commands.map((c) => {
                const active = c.id === selected?.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setSelectedId(c.id)}
                    className={
                      "rounded-full border px-3 py-1 font-mono text-[length:13px] font-semibold transition-colors " +
                      (active
                        ? "border-foreground/70 bg-field text-foreground"
                        : "border-border bg-transparent text-muted-foreground hover:text-foreground")
                    }
                  >
                    !{c.name}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="space-y-1">
            <span className="text-sm font-semibold">
              {t("commands.simulator.template")}
            </span>
            <p
              className="break-words rounded-xl border border-border bg-field px-3 py-2 font-mono text-sm"
              data-testid="sim-template"
            >
              {selected?.response}
            </p>
          </div>
          <label className="block space-y-1">
            <span className="text-sm font-semibold">
              {t("commands.simulator.user")}
            </span>
            <Input value={user} onChange={(e) => setUser(e.target.value)} />
          </label>
          <label className="block space-y-1">
            <span className="text-sm font-semibold">
              {t("commands.simulator.message")}
            </span>
            <Input
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") run();
              }}
            />
          </label>
          <Button type="button" onClick={run}>
            <Play aria-hidden="true" className="size-4" />
            {t("commands.simulator.run")}
          </Button>
        </div>
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">
            {t("commands.simulator.log")}
          </h3>
          <ul
            className="min-h-48 space-y-2 rounded-2xl border border-border bg-background p-3"
            aria-live="polite"
            data-testid="sim-log"
          >
            {lines.length === 0 ? (
              <li className="text-sm text-muted-foreground">
                {t("commands.simulator.logEmpty")}
              </li>
            ) : (
              lines.map((line) => (
                <li key={line.id} className="text-sm">
                  <span
                    className={
                      line.bot
                        ? "font-semibold text-[var(--tint-p)]"
                        : "font-semibold"
                    }
                  >
                    {line.author}
                  </span>
                  <span className="text-muted-foreground">: </span>
                  <span className="break-words">{line.text}</span>
                </li>
              ))
            )}
          </ul>
        </div>
      </div>
    </CollapsibleSection>
  );
}
