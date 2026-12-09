/**
 * „Weitere Twitch-Rechte“ (Audit 07, §11): Die Erstanmeldung holt nur Chat und die Basis-Ereignisse. Verwaltungsrechte
 * (Moderation, Raids, Titel ändern …) schaltet die Streamerin hier einzeln frei; dafür folgt eine erneute
 * Device-Flow-Anmeldung, die schon erteilte Rechte mitnimmt. Der Stand kommt aus den gespeicherten Rechten des Tokens
 * (`twitch.scopes`), nie aus einer Annahme: ohne Liste zeigt das Feld nichts.
 * Tokens von twitchtokengenerator.com lassen sich so nicht erweitern (die App der Generator-Seite ist vertraulich,
 * ihre Tokens erneuert nur der Dienst): dort zeigt das Feld nur den Stand und verweist auf den Generator.
 */

import * as React from "react";
import { ExternalLink } from "lucide-react";
import { FEATURE_SCOPES, OPTIONAL_TWITCH_FEATURES, type TwitchFeature } from "@cactus/contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { missingScopes, useTwitchTokenRights } from "@/hooks/use-twitch-scopes";
import { useI18n } from "@/i18n";
import type { DeviceFlowOptions } from "@/services/twitch/auth";

interface TwitchRightsPanelProps {
  /** Wechselt nach einer Anmeldung, damit der Stand neu gelesen wird. */
  refreshKey: string;
  /** Eine Anmeldung läuft oder Client-ID/Einstellungen fehlen: nichts anfordern. */
  disabled: boolean;
  onRequest: (options: DeviceFlowOptions) => void;
  /** Öffnet twitchtokengenerator.com im Systembrowser. */
  onOpenGenerator: () => void;
}

export function TwitchRightsPanel({ refreshKey, disabled, onRequest, onOpenGenerator }: TwitchRightsPanelProps): React.JSX.Element | null {
  const { t } = useI18n();
  const { granted, fromGenerator } = useTwitchTokenRights(refreshKey);
  const [selected, setSelected] = React.useState<ReadonlySet<TwitchFeature>>(new Set());

  // Nach einer Anmeldung zählt nur, was noch fehlt.
  React.useEffect(() => {
    setSelected(new Set());
  }, [refreshKey]);

  if (granted === null) return null;

  const rows = OPTIONAL_TWITCH_FEATURES.map((feature) => ({
    feature,
    scopes: FEATURE_SCOPES[feature],
    open: (missingScopes(granted, FEATURE_SCOPES[feature]) ?? []).length > 0,
  }));
  const anyUnlocked = rows.some((row) => row.scopes.some((scope) => granted.includes(scope)));
  const wanted = rows.filter((row) => row.open && selected.has(row.feature)).map((row) => row.feature);

  const toggle = (feature: TwitchFeature, checked: boolean): void => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(feature);
      else next.delete(feature);
      return next;
    });
  };

  return (
    <div className="space-y-2.5 border-t border-border/60 pt-2.5" data-testid="twitch-rights-panel">
      <div className="space-y-1">
        <h4 className="text-label font-semibold">{t("settings.accounts.rights.title")}</h4>
        <p className="text-caption text-muted-foreground">
          {t(fromGenerator ? "settings.accounts.rights.generatorIntro" : "settings.accounts.rights.intro")}
        </p>
      </div>
      <ul className="space-y-2">
        {rows.map(({ feature, scopes, open }) => {
          const id = `twitch-right-${feature}`;
          return (
            <li key={feature} className="flex items-start gap-2.5">
              {fromGenerator ? null : (
                <Checkbox
                  id={id}
                  className="mt-0.5"
                  checked={!open || selected.has(feature)}
                  disabled={!open || disabled}
                  onCheckedChange={(value) => toggle(feature, value === true)}
                />
              )}
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <label htmlFor={id} className="text-label font-medium">
                    {t(`wizard.twitch.scopeGroups.${feature}`)}
                  </label>
                  <Badge variant={open ? "outline" : "success"}>
                    {t(open ? "settings.accounts.rights.missing" : "settings.accounts.rights.granted")}
                  </Badge>
                </div>
                <p className="break-ids text-caption text-muted-foreground">{scopes.join(", ")}</p>
              </div>
            </li>
          );
        })}
      </ul>
      {fromGenerator ? (
        <Button type="button" size="sm" variant="outline" onClick={onOpenGenerator}>
          <ExternalLink aria-hidden="true" className="size-3.5" />
          {t("settings.accounts.rights.generatorOpen")}
        </Button>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={disabled || wanted.length === 0}
              onClick={() => onRequest({ features: wanted })}
            >
              {t("settings.accounts.rights.request")}
            </Button>
            {anyUnlocked ? (
              <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => onRequest({ baseOnly: true })}>
                {t("settings.accounts.rights.reset")}
              </Button>
            ) : null}
          </div>
          {anyUnlocked ? <p className="text-caption text-muted-foreground">{t("settings.accounts.rights.resetNote")}</p> : null}
        </>
      )}
    </div>
  );
}
