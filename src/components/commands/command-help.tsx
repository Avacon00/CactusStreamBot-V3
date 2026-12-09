/**
 * Hilfe & Vorlagen (Redesign v3): Beispiel-Befehle zum Übernehmen und die
 * Variablen-Referenz. Beides stützt sich auf die echte Vorlagen-Engine
 * (TEMPLATE_VARS aus @cactus/core) — keine Variable, die die Laufzeit nicht kennt.
 * „Übernehmen" öffnet den normalen Editor mit Vorbelegung; gespeichert wird erst dort.
 */

import * as React from "react";
import { Copy, Plus } from "lucide-react";
import { TEMPLATE_VARS, type TemplateVar } from "@cactus/core";
import { Button } from "@/components/ui/button";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { copyToClipboard } from "@/lib/utils";

const EXAMPLES = [
  {
    id: "welcome",
    name: "!willkommen",
    response: "Hallo @{user}, willkommen im Stream! 🌵 Schön, dass du da bist!",
  },
  {
    id: "watered",
    name: "!gegossen",
    response: "Der Kaktus wurde schon {count}-mal gegossen!",
  },
  { id: "title", name: "!thema", response: "Heute bei {channel}: {title}" },
] as const;

export function CommandHelp({
  onUseExample,
}: {
  onUseExample: (preset: { name: string; response: string }) => void;
}): React.JSX.Element {
  const { t } = useI18n();

  const copy = async (text: string): Promise<void> => {
    const ok = await copyToClipboard(text);
    toast[ok ? "success" : "error"](
      ok ? t("common.copied") : t("common.copyFailed"),
    );
  };

  return (
    <CollapsibleSection
      id="cmd-help"
      tint="rosa"
      title={t("commands.help.title")}
      subtitle={t("commands.help.subtitle")}
    >
      <h3 className="font-display text-[length:14px] font-semibold">
        {t("commands.help.examplesTitle")}
      </h3>
      <p className="-mt-2 text-caption text-muted-foreground">
        {t("commands.help.examplesBody")}
      </p>
      <ul className="space-y-2.5">
        {EXAMPLES.map((example) => (
          <li
            key={example.id}
            className="flex flex-col gap-1.5 rounded-xl border border-border bg-field p-3"
          >
            <span className="font-mono text-[length:13.5px] font-bold">
              {example.name}
            </span>
            <span className="text-caption text-muted-foreground">
              {t(`commands.help.examples.${example.id}`)}
            </span>
            <code className="break-words rounded-lg text-[length:13px]">
              {example.response}
            </code>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  onUseExample({
                    name: example.name,
                    response: example.response,
                  })
                }
              >
                <Plus aria-hidden="true" className="size-3.5" />
                {t("commands.help.use")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void copy(example.response)}
              >
                <Copy aria-hidden="true" className="size-3.5" />
                {t("common.copy")}
              </Button>
            </div>
          </li>
        ))}
      </ul>

      <h3 className="pt-2 font-display text-[length:14px] font-semibold">
        {t("commands.help.varsTitle")}
      </h3>
      <p className="-mt-2 text-caption text-muted-foreground">
        {t("commands.help.varsBody")}
      </p>
      <ul className="space-y-2.5">
        {TEMPLATE_VARS.map((name: TemplateVar) => (
          <li
            key={name}
            className="flex items-start gap-2.5 rounded-xl border border-border bg-field p-3"
          >
            <code className="shrink-0 rounded-full border border-border bg-card px-2.5 py-0.5 font-mono text-xs font-bold">{`{${name}}`}</code>
            <p className="text-[length:13px]">{t(`commands.help.vars.${name}`)}</p>
          </li>
        ))}
      </ul>
    </CollapsibleSection>
  );
}
