/**
 * „Integrierte Chat-Befehle“ (Prototyp): Die eingebauten Aktionsbefehle lassen sich ein- und ausschalten,
 * bekommen eine Mindestrolle und einen Cooldown pro Zuschauer; „Befehlsregeln speichern“ übernimmt die
 * Änderungen. Die Regeln gelten sofort im Chat (siehe services/commands/builtin-policies).
 *
 * `!tts` und `!sr` haben eigene Einstellungen (Berechtigung und Cooldown dort) und erscheinen hier nur
 * mit Verweis. Ein eigener Befehl mit demselben Namen verdrängt den eingebauten Aktionsbefehl; `!tts` und `!sr`
 * laufen daneben weiter (use-twitch ruft alle drei Pfade).
 */

import * as React from "react";
import { Check, Terminal } from "lucide-react";
import {
  MAX_COMMAND_COOLDOWN_SECONDS,
  type BuiltinCommandKey,
  type BuiltinCommandPolicy,
  type UserLevel,
} from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { AppLink } from "@/components/ui/app-link";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { getBuiltinPolicies, saveBuiltinPolicies, type BuiltinPolicyMap } from "@/services/commands/builtin-policies";
import { useRegisterDirty } from "@/stores/useUnsavedStore";

const USER_LEVELS: readonly UserLevel[] = ["everyone", "subscriber", "vip", "moderator", "broadcaster"];

interface BuiltinCommandDoc {
  id: string;
  trigger: string;
  aliases?: readonly string[];
  /** Regel-Schlüssel; fehlt er, verwaltet eine andere Einstellungsseite den Befehl. */
  policy?: BuiltinCommandKey;
  settingsLink?: { to: string; labelKey: string };
}

/** „!marker [text]“ → „!marker“: der Name für Screenreader-Beschriftungen ohne Argumenthinweis. */
function commandName(trigger: string): string {
  return trigger.split(" ")[0] ?? trigger;
}

const BUILTIN_COMMAND_DOCS: readonly BuiltinCommandDoc[] = [
  { id: "watchtime", trigger: "!watchtime", aliases: ["!wt"], policy: "watchtime" },
  { id: "roulette", trigger: "!roulette <amount|all>", policy: "roulette" },
  { id: "duell", trigger: "!duell @user <amount>", aliases: ["!duel"], policy: "duell" },
  { id: "accept", trigger: "!accept", policy: "accept" },
  {
    id: "redeem",
    trigger: "!redeem [code]",
    policy: "redeem",
    settingsLink: { to: "/community", labelKey: "commands.builtin.openCommunity" },
  },
  {
    id: "vote",
    trigger: "!vote <number>",
    policy: "vote",
    settingsLink: { to: "/community", labelKey: "commands.builtin.openCommunity" },
  },
  { id: "clip", trigger: "!clip", policy: "clip" },
  { id: "shoutout", trigger: "!so @channel", aliases: ["!shoutout"], policy: "shoutout" },
  { id: "marker", trigger: "!marker [text]", aliases: ["!kapitel", "!chapter"], policy: "marker" },
  { id: "replay", trigger: "!replay", aliases: ["!var"], policy: "replay" },
  { id: "raid", trigger: "!raid @channel", policy: "raid" },
  { id: "unraid", trigger: "!unraid", policy: "unraid" },
  { id: "quote", trigger: "!quote [number]", aliases: ["!zitat"], policy: "quote" },
  { id: "permit", trigger: "!permit <name>", policy: "permit" },
  {
    id: "tts",
    trigger: "!tts <text>",
    aliases: ["!speak", "!say"],
    settingsLink: { to: "/settings/tts", labelKey: "commands.builtin.openTts" },
  },
  {
    id: "sr",
    trigger: "!sr <query/URL>",
    settingsLink: { to: "/settings/songRequests", labelKey: "commands.builtin.openSongRequests" },
  },
];

function sameMap(a: BuiltinPolicyMap, b: BuiltinPolicyMap): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function BuiltinCommandsPanel(): React.JSX.Element {
  const { t } = useI18n();
  const [saved, setSaved] = React.useState<BuiltinPolicyMap | null>(null);
  const [draft, setDraft] = React.useState<BuiltinPolicyMap | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    void getBuiltinPolicies().then((policies) => {
      if (cancelled) return;
      setSaved(policies);
      setDraft(policies);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const dirty = saved !== null && draft !== null && !sameMap(saved, draft);

  const save = React.useCallback(async (): Promise<boolean> => {
    if (draft === null) return false;
    setSaving(true);
    try {
      await saveBuiltinPolicies(draft);
      setSaved(draft);
      toast.success(t("commands.builtin.saved"));
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
      return false;
    } finally {
      setSaving(false);
    }
  }, [draft, t]);

  useRegisterDirty("commands.builtinPolicies", dirty, {
    onSave: save,
    onReset: () => setDraft(saved),
  });

  const patch = (key: BuiltinCommandKey, change: Partial<BuiltinCommandPolicy>): void =>
    setDraft((current) => (current === null ? current : { ...current, [key]: { ...current[key], ...change } }));

  return (
    <div className="space-y-4">
      <Alert variant="info">
        <div className="space-y-1">
          <p className="font-medium text-foreground">{t("commands.builtin.title")}</p>
          <p>{t("commands.builtin.intro")}</p>
          <p className="text-meta">{t("commands.builtin.overrideHint")}</p>
        </div>
      </Alert>

      <ul className="grid gap-2.5" data-testid="builtin-commands">
        {BUILTIN_COMMAND_DOCS.map((doc) => {
          const policy = doc.policy && draft ? draft[doc.policy] : undefined;
          const key = doc.policy;
          const off = policy !== undefined && !policy.enabled;
          return (
            <li
              key={doc.id}
              data-testid={`builtin-${doc.id}`}
              className={`rounded-xl border border-border bg-field p-3 ${off ? "opacity-70" : ""}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-[1_1_16rem] space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Terminal aria-hidden="true" className="size-3.5 text-muted-foreground" />
                    <code className="text-label font-semibold text-foreground">{doc.trigger}</code>
                    {!doc.policy ? <Badge variant="outline">{t("commands.builtin.managedIn")}</Badge> : null}
                  </div>
                  <p className="text-caption text-muted-foreground">{t(`commands.builtin.items.${doc.id}`)}</p>
                  {doc.aliases && doc.aliases.length > 0 ? (
                    <p className="text-meta text-muted-foreground">
                      {t("commands.tabs.aliases")}: <code className="font-mono text-foreground">{doc.aliases.join(", ")}</code>
                    </p>
                  ) : null}
                  {doc.settingsLink ? (
                    <AppLink to={doc.settingsLink.to} className={buttonVariants("ghost", "sm")}>
                      {t(doc.settingsLink.labelKey)}
                    </AppLink>
                  ) : null}
                </div>

                {policy !== undefined && key !== undefined ? (
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Select
                      value={policy.userLevel}
                      onValueChange={(value) => patch(key, { userLevel: value as UserLevel })}
                    >
                      <SelectTrigger className="h-9 w-auto min-w-36" aria-label={t("commands.builtin.roleFor", { command: commandName(doc.trigger) })}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {USER_LEVELS.map((level) => (
                          <SelectItem key={level} value={level}>
                            {t(`commands.userLevel.${level}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <label className="flex items-center gap-2 text-caption text-muted-foreground">
                      {t("commands.builtin.cooldown")}
                      <NumberInput
                        min={0}
                        max={MAX_COMMAND_COOLDOWN_SECONDS}
                        className="h-10 w-20"
                        aria-label={t("commands.builtin.cooldownFor", { command: commandName(doc.trigger) })}
                        value={policy.cooldownSeconds}
                        onValueChange={(value) =>
                          patch(key, { cooldownSeconds: Math.min(MAX_COMMAND_COOLDOWN_SECONDS, Math.max(0, Math.trunc(value))) })
                        }
                      />
                    </label>
                    <Switch
                      checked={policy.enabled}
                      onCheckedChange={(checked) => patch(key, { enabled: checked })}
                      aria-label={t("commands.builtin.enabledFor", { command: commandName(doc.trigger) })}
                    />
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="flex justify-end">
        <Button type="button" busy={saving} disabled={!dirty || saving} onClick={() => void save()}>
          <Check aria-hidden="true" className="size-4" />
          {t("commands.builtin.save")}
        </Button>
      </div>
    </div>
  );
}
