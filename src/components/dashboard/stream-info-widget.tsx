/**
 * Stream-Infos (Redesign v3): Titel und Kategorie direkt im Dashboard ändern.
 * Gleiche Helix-Aufrufe wie der Editor im Session-Widget (channels / search/categories).
 * Tags kommen aus `channels.tags` und werden beim Aktualisieren mitgeschickt.
 */

import * as React from "react";
import { Plus, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { isValidTwitchTag, twitchApi, TWITCH_MAX_TAGS, type TwitchCategory } from "@/services/twitch/api";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useLiveStreamStore } from "@/stores/useLiveStreamStore";

function minutesAgo(atMs: number, lang: string): string {
  const minutes = Math.max(1, Math.round((Date.now() - atMs) / 60_000));
  return new Intl.RelativeTimeFormat(lang, {
    numeric: "always",
    style: "short",
  }).format(-minutes, "minute");
}

export function StreamInfoWidget(): React.JSX.Element {
  const { t, lang } = useI18n();
  const apiConnected = useConnectionStore(
    (s) => s.twitch.api.state === "connected",
  );
  const [title, setTitle] = React.useState("");
  const [gameId, setGameId] = React.useState("");
  const [gameName, setGameName] = React.useState("");
  const [hadGame, setHadGame] = React.useState(false);
  const [results, setResults] = React.useState<TwitchCategory[]>([]);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [savedAt, setSavedAt] = React.useState<number | null>(null);
  const [tags, setTags] = React.useState<string[]>([]);
  const [tagDraft, setTagDraft] = React.useState("");
  const [, tick] = React.useReducer((n: number) => n + 1, 0);

  // „Zuletzt gespeichert vor … Min" läuft mit.
  React.useEffect(() => {
    if (savedAt === null) return;
    const timer = setInterval(tick, 30_000);
    return () => clearInterval(timer);
  }, [savedAt]);

  const addTag = (): void => {
    const tag = tagDraft.trim().replace(/^#/, "");
    if (!isValidTwitchTag(tag) || tags.length >= TWITCH_MAX_TAGS) {
      setError(t("dashboard.streamInfo.tagInvalid", { max: TWITCH_MAX_TAGS }));
      return;
    }
    if (!tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) setTags([...tags, tag]);
    setTagDraft("");
    setError(null);
  };

  React.useEffect(() => {
    if (!apiConnected) return;
    let disposed = false;
    twitchApi
      .getChannelInfo()
      .then((info) => {
        if (disposed) return;
        setTitle(info.title);
        setGameId(info.gameId);
        setGameName(info.gameName);
        setHadGame(info.gameId.trim() !== "");
        setTags(info.tags);
      })
      .catch((err: unknown) => {
        if (!disposed)
          setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      disposed = true;
    };
  }, [apiConnected]);

  const search = async (): Promise<void> => {
    const query = gameName.trim();
    if (!query || !apiConnected) return;
    try {
      setResults(await twitchApi.searchCategories(query));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const save = async (): Promise<void> => {
    if (!apiConnected) return;
    const cleanTitle = title.trim();
    const nextGameId = gameId.trim()
      ? gameId.trim()
      : hadGame
        ? "0"
        : undefined;
    if (!cleanTitle && !nextGameId) return;
    setSaving(true);
    setError(null);
    try {
      await twitchApi.updateChannelInfo({
        ...(cleanTitle ? { title: cleanTitle } : {}),
        ...(nextGameId ? { gameId: nextGameId } : {}),
        tags,
      });
      useLiveStreamStore
        .getState()
        .setChannelMeta({
          title: cleanTitle || title,
          gameName: nextGameId === "0" ? "" : gameName,
        });
      setSavedAt(Date.now());
      toast.success(t("dashboard.session.streamEditor.saved"));
    } catch (err) {
      setError(
        t("dashboard.session.streamEditor.saveError", {
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="dashboard-widget-card">
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle>{t("dashboard.widgets.stream-info")}</CardTitle>
        {savedAt !== null ? (
          <span className="text-meta text-muted-foreground">
            {t("dashboard.streamInfo.savedAgo", {
              when: minutesAgo(savedAt, lang),
            })}
          </span>
        ) : null}
      </CardHeader>
      <CardContent className="@container space-y-3">
        {!apiConnected ? (
          <p role="status" className="text-caption text-muted-foreground">
            {t("dashboard.streamInfo.needsTwitch")}
          </p>
        ) : (
          <>
            {/* Breite der Karte entscheidet (nicht des Fensters): schmal = alles untereinander; breit = Titel, Kategorie
                und „Aktualisieren“ in einer Reihe, die Tags darunter über die volle Breite (sechs Tags in einer
                schmalen Spalte stapelten sich hoch und drückten die Felder nach unten). */}
            <div className="grid gap-3 @2xl:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_auto] @2xl:items-end">
              <label className="space-y-1 @2xl:col-start-1 @2xl:row-start-1">
                <span className="text-meta font-semibold">
                  {t("dashboard.streamInfo.title")}
                </span>
                <Input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={140}
                />
              </label>
              <label className="space-y-1 @2xl:col-start-2 @2xl:row-start-1">
                <span className="text-meta font-semibold">
                  {t("dashboard.streamInfo.category")}
                </span>
                <span className="relative block">
                  <Input
                    value={gameName}
                    onChange={(e) => {
                      setGameName(e.target.value);
                      setGameId("");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void search();
                      }
                    }}
                    className="pr-9"
                  />
                  <button
                    type="button"
                    onClick={() => void search()}
                    aria-label={t("dashboard.session.streamEditor.search")}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <Search aria-hidden="true" className="size-4" />
                  </button>
                </span>
              </label>
              <div className="flex flex-wrap items-center gap-1.5 @2xl:col-span-3 @2xl:row-start-2" aria-label={t("dashboard.streamInfo.tags")} role="group">
                {tags.map((tag, i) => (
                  <span
                    key={tag}
                    className={`tint-${["mint", "blau", "rosa", "gelb", "lila"][i % 5]} group/tag inline-flex items-center gap-1 rounded-full bg-[var(--tint-f)] px-3 py-1 text-xs font-semibold text-[var(--tint-i)]`}
                  >
                    {tag}
                    <button
                      type="button"
                      onClick={() => setTags(tags.filter((other) => other !== tag))}
                      aria-label={t("dashboard.streamInfo.removeTag", { tag })}
                      className="opacity-50 hover:opacity-100"
                    >
                      <X aria-hidden="true" className="size-3" />
                    </button>
                  </span>
                ))}
                {tags.length < TWITCH_MAX_TAGS ? (
                  <span className="inline-flex items-center rounded-full border border-dashed border-border pl-2.5">
                    <input
                      value={tagDraft}
                      onChange={(e) => setTagDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addTag();
                        }
                      }}
                      placeholder={t("dashboard.streamInfo.tagPlaceholder")}
                      aria-label={t("dashboard.streamInfo.tagPlaceholder")}
                      maxLength={25}
                      className="w-20 bg-transparent text-xs outline-none"
                    />
                    <button
                      type="button"
                      onClick={addTag}
                      aria-label={t("dashboard.streamInfo.addTag")}
                      className="px-1.5 py-1 text-muted-foreground hover:text-foreground"
                    >
                      <Plus aria-hidden="true" className="size-3.5" />
                    </button>
                  </span>
                ) : null}
              </div>
              <Button
                type="button"
                className="w-full @2xl:col-start-3 @2xl:row-start-1 @2xl:w-auto"
                busy={saving}
                onClick={() => void save()}
              >
                {t("dashboard.streamInfo.update")}
              </Button>
            </div>
            {results.length > 0 ? (
              <ul
                className="flex flex-wrap gap-1.5"
                aria-label={t("dashboard.streamInfo.category")}
              >
                {results.slice(0, 8).map((category) => (
                  <li key={category.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setGameId(category.id);
                        setGameName(category.name);
                        setResults([]);
                      }}
                      className="tint-grau rounded-full bg-[var(--tint-f)] px-3 py-1 text-xs font-semibold text-[var(--tint-i)]"
                    >
                      {category.name}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {error ? (
              <p
                role="alert"
                className="break-ids text-caption text-destructive-text"
              >
                {error}
              </p>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
