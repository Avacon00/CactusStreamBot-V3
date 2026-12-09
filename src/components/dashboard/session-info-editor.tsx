/**
 * Kompakter Stream-Titel- & Kategorie-Editor für das Session-Widget auf dem Dashboard.
 * Spricht über twitchApi (Helix `GET channels`, `GET search/categories`, `PATCH channels`).
 */

import * as React from "react";
import { Pencil, Search, Tag, X } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { twitchApi, type TwitchCategory } from "@/services/twitch/api";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useLiveStreamStore } from "@/stores/useLiveStreamStore";

export interface SessionInfoEditorProps {
  label?: string;
  className?: string;
}

export function SessionInfoEditor({
  label,
  className,
}: SessionInfoEditorProps = {}): React.JSX.Element {
  const { t } = useI18n();
  const apiConnected = useConnectionStore(
    (s) => s.twitch.api.state === "connected",
  );

  const [open, setOpen] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [searching, setSearching] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const [title, setTitle] = React.useState("");
  const [gameId, setGameId] = React.useState("");
  const [gameName, setGameName] = React.useState("");
  const [hadInitialGame, setHadInitialGame] = React.useState(false);

  const [categoryQuery, setCategoryQuery] = React.useState("");
  const [categories, setCategories] = React.useState<TwitchCategory[]>([]);
  const [searchedOnce, setSearchedOnce] = React.useState(false);

  const requestGenRef = React.useRef(0);

  const loadChannel = React.useCallback(async () => {
    const gen = ++requestGenRef.current;
    setLoading(true);
    setError(null);
    try {
      const info = await twitchApi.getChannelInfo();
      if (requestGenRef.current !== gen) return;
      setTitle(info.title);
      setGameId(info.gameId);
      setGameName(info.gameName);
      setHadInitialGame(info.gameId.trim() !== "");
      useLiveStreamStore
        .getState()
        .setChannelMeta({ title: info.title, gameName: info.gameName });
    } catch (err) {
      if (requestGenRef.current !== gen) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (requestGenRef.current === gen) setLoading(false);
    }
  }, []);

  const handleOpen = (): void => {
    setOpen(true);
    setCategories([]);
    setCategoryQuery("");
    setSearchedOnce(false);
    setError(null);
    if (apiConnected) {
      void loadChannel();
    }
  };

  const handleOpenChange = (next: boolean): void => {
    if (!next) {
      requestGenRef.current += 1;
    }
    setOpen(next);
  };

  const runSearch = async (): Promise<void> => {
    const clean = categoryQuery.trim();
    if (!clean || !apiConnected) return;
    setSearching(true);
    setError(null);
    try {
      const found = await twitchApi.searchCategories(clean);
      setCategories(found);
      setSearchedOnce(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  };

  const save = async (): Promise<void> => {
    if (!apiConnected) return;
    const cleanTitle = title.trim();
    const nextGameId = gameId.trim()
      ? gameId.trim()
      : hadInitialGame
        ? "0"
        : undefined;
    if (!cleanTitle && !nextGameId) return;

    setSaving(true);
    setError(null);
    try {
      await twitchApi.updateChannelInfo({
        ...(cleanTitle ? { title: cleanTitle } : {}),
        ...(nextGameId ? { gameId: nextGameId } : {}),
      });
      useLiveStreamStore.getState().setChannelMeta({
        title: cleanTitle || title,
        gameName: nextGameId === "0" ? "" : gameName,
      });
      toast.success(t("dashboard.session.streamEditor.saved"));
      setOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(t("dashboard.session.streamEditor.saveError", { error: msg }));
    } finally {
      setSaving(false);
    }
  };

  const controlsDisabled = !apiConnected || loading || saving;
  const canSave =
    apiConnected &&
    !loading &&
    (title.trim() !== "" || gameId.trim() !== "" || hadInitialGame);

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className={className ?? "h-7 gap-1 px-2 text-meta"}
        onClick={handleOpen}
      >
        <Pencil aria-hidden="true" className="size-3" />
        {label ?? t("dashboard.session.editStreamInfo")}
      </Button>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {t("dashboard.session.streamEditor.title")}
            </DialogTitle>
            <DialogDescription>
              {t("dashboard.session.streamEditor.description")}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            {!apiConnected ? (
              <Alert variant="warning">
                {t("dashboard.session.streamEditor.disconnected")}
              </Alert>
            ) : null}
            {loading ? (
              <p className="text-caption text-muted-foreground">
                {t("dashboard.session.streamEditor.loading")}
              </p>
            ) : null}
            {error ? (
              <Alert
                variant="destructive"
                onRetry={apiConnected ? () => void loadChannel() : undefined}
              >
                {error}
              </Alert>
            ) : null}

            <Field>
              <FieldLabel htmlFor="stream-editor-title">
                {t("dashboard.session.streamEditor.streamTitle")}
              </FieldLabel>
              <Input
                id="stream-editor-title"
                maxLength={140}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t(
                  "dashboard.session.streamEditor.streamTitlePlaceholder",
                )}
                disabled={controlsDisabled}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="stream-editor-category">
                {t("dashboard.session.streamEditor.category")}
              </FieldLabel>
              <div className="mb-2 flex flex-wrap items-center gap-2">
                {gameName ? (
                  <Badge variant="outline" className="gap-1">
                    <Tag aria-hidden="true" className="size-3" />
                    {t("dashboard.session.streamEditor.selectedCategory", {
                      name: gameName,
                    })}
                  </Badge>
                ) : (
                  <span className="text-caption text-muted-foreground">
                    {t("dashboard.session.streamEditor.noCategory")}
                  </span>
                )}
                {gameId || gameName ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 gap-1 px-2 text-meta"
                    disabled={controlsDisabled}
                    onClick={() => {
                      setGameId("");
                      setGameName("");
                    }}
                  >
                    <X aria-hidden="true" className="size-3" />
                    {t("dashboard.session.streamEditor.clearCategory")}
                  </Button>
                ) : null}
              </div>

              <div className="flex gap-2">
                <Input
                  id="stream-editor-category"
                  value={categoryQuery}
                  onChange={(e) => setCategoryQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void runSearch();
                    }
                  }}
                  placeholder={t(
                    "dashboard.session.streamEditor.categoryQueryPlaceholder",
                  )}
                  disabled={controlsDisabled || searching}
                />
                <Button
                  type="button"
                  variant="outline"
                  busy={searching}
                  disabled={controlsDisabled || categoryQuery.trim() === ""}
                  onClick={() => void runSearch()}
                >
                  <Search aria-hidden="true" className="size-3.5" />
                  {t("dashboard.session.streamEditor.search")}
                </Button>
              </div>

              {searchedOnce && categories.length === 0 ? (
                <p className="mt-2 text-caption text-muted-foreground">
                  {t("dashboard.session.streamEditor.noResults")}
                </p>
              ) : null}

              {categories.length > 0 ? (
                <ul
                  className="mt-2 max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border p-1.5"
                  role="listbox"
                >
                  {categories.map((cat) => {
                    const selected = cat.id === gameId;
                    return (
                      <li key={cat.id}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={selected}
                          className={`flex w-full items-center justify-between rounded px-2 py-1 text-left text-caption transition-colors ${
                            selected
                              ? "bg-accent font-medium text-accent-foreground"
                              : "hover:bg-muted"
                          }`}
                          onClick={() => {
                            setGameId(cat.id);
                            setGameName(cat.name);
                          }}
                        >
                          <span>{cat.name}</span>
                          <span className="font-mono text-meta text-muted-foreground">
                            {cat.id}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </Field>
          </div>

          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setOpen(false)}
              disabled={saving}
            >
              {t("common.cancel")}
            </Button>
            <Button
              busy={saving}
              disabled={!canSave}
              onClick={() => void save()}
            >
              {t("dashboard.session.streamEditor.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
