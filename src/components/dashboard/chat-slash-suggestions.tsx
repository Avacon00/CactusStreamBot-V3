/**
 * Vorschlagsliste der Slash-Befehle über dem Chat-Eingabefeld. Die Tastatur bedient das Eingabefeld selbst
 * (Combobox-Muster): Der Fokus bleibt dort, die Liste zeigt nur die aktive Zeile.
 */

import * as React from "react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import type { SlashCommand } from "@/services/twitch/slash-commands";

export const SLASH_LIST_ID = "chat-slash-list";
export const slashOptionId = (name: string): string => `chat-slash-${name}`;

export function ChatSlashSuggestions({
  commands,
  active,
  onHover,
  onPick,
}: {
  commands: readonly SlashCommand[];
  active: number;
  onHover: (index: number) => void;
  onPick: (command: SlashCommand) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const activeRef = React.useRef<HTMLLIElement | null>(null);

  React.useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [active, commands.length]);

  return (
    <ul
      id={SLASH_LIST_ID}
      role="listbox"
      aria-label={t("dashboard.chat.slash.listLabel")}
      className="absolute inset-x-0 bottom-full z-20 mb-1 max-h-56 overflow-y-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-card"
    >
      {commands.map((command, index) => (
        <li
          key={command.name}
          ref={index === active ? activeRef : undefined}
          id={slashOptionId(command.name)}
          role="option"
          aria-selected={index === active}
          className={cn(
            "flex cursor-pointer flex-wrap items-baseline justify-between gap-x-3 rounded-lg px-2 py-1",
            index === active && "bg-secondary text-secondary-foreground",
          )}
          // Der Klick darf dem Eingabefeld den Fokus nicht nehmen.
          onMouseDown={(event) => event.preventDefault()}
          onMouseMove={() => onHover(index)}
          onClick={() => onPick(command)}
        >
          <span className="text-label">
            <span className="font-semibold">/{command.name}</span>
            {command.hasArgs ? ` ${t(`dashboard.chat.slash.commands.${command.name}.args`)}` : ""}
          </span>
          <span className={cn("text-meta", index !== active && "text-muted-foreground")}>
            {t(`dashboard.chat.slash.commands.${command.name}.description`)}
          </span>
        </li>
      ))}
    </ul>
  );
}
