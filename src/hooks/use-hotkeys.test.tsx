// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { DEFAULT_ACTION_CONDITIONS, type ActionDefinition } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { ThemeProvider } from "@/components/theme-provider";

const { runManually, repo, toastApi } = vi.hoisted(() => ({
  runManually: vi.fn(),
  repo: { list: vi.fn() },
  toastApi: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("@/hooks/use-actions", () => ({ runActionFromKey: runManually, invalidateActionsCache: vi.fn() }));
vi.mock("@/services/database/repositories/actions", () => ({ actionsRepo: repo }));
vi.mock("@/components/ui/toast", () => ({ toast: toastApi }));

import { GlobalHotkeys } from "./use-hotkeys";
import { useActionsStore } from "@/stores/useActionsStore";
import { useUiStore } from "@/stores/useUiStore";

const sample: ActionDefinition = {
  id: "a1",
  name: "Hydrate",
  enabled: true,
  trigger: { kind: "manual" },
  conditions: { ...DEFAULT_ACTION_CONDITIONS },
  steps: [{ type: "chat", text: "Trinken!" }],
  runCount: 0,
  lastRunAtMs: null,
  createdAtMs: 1,
  updatedAtMs: 1,
};

function Where(): React.JSX.Element {
  return <output data-testid="where">{useLocation().pathname}</output>;
}

function show(disabled = false) {
  return render(
    <LanguageProvider>
      <ThemeProvider>
        <MemoryRouter initialEntries={["/"]}>
          <input aria-label="Feld" />
          <Where />
          <GlobalHotkeys disabled={disabled} />
        </MemoryRouter>
      </ThemeProvider>
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  vi.clearAllMocks();
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  repo.list.mockResolvedValue([sample]);
  useActionsStore.setState({ items: [], error: null, loading: false });
  useUiStore.setState({ streamerMode: false });
});
afterEach(cleanup);

it("Strg+K öffnet die Palette, auch aus einem Eingabefeld, und Escape schließt sie", async () => {
  const user = userEvent.setup();
  show();
  await user.click(screen.getByLabelText("Feld"));
  await user.keyboard("{Control>}k{/Control}");
  expect(await screen.findByRole("combobox", { name: "Befehl suchen" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("combobox")).not.toBeInTheDocument());
});

it("tippen, mit Pfeilen wählen und mit Enter zur Seite wechseln", async () => {
  const user = userEvent.setup();
  show();
  await user.keyboard("{Control>}k{/Control}");
  await user.keyboard("modera");
  expect(await screen.findByRole("status")).toHaveTextContent(/Treffer/);
  await user.keyboard("{Enter}");
  expect(screen.getByTestId("where")).toHaveTextContent("/moderation");
  await waitFor(() => expect(screen.queryByRole("combobox")).not.toBeInTheDocument());
});

it("Pfeil nach unten ändert die markierte Zeile (aria-activedescendant)", async () => {
  const user = userEvent.setup();
  show();
  await user.keyboard("{Control>}k{/Control}");
  const box = await screen.findByRole("combobox");
  const first = box.getAttribute("aria-activedescendant");
  await user.keyboard("{ArrowDown}");
  expect(box.getAttribute("aria-activedescendant")).not.toBe(first);
  expect(screen.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
});

it("keine Treffer zeigt einen ehrlichen Hinweis", async () => {
  const user = userEvent.setup();
  show();
  await user.keyboard("{Control>}k{/Control}");
  await user.keyboard("qqqqzzzz");
  expect(await screen.findByRole("status")).toHaveTextContent("Nichts gefunden");
});

it("führt eine Aktion wirklich aus und meldet das Ergebnis", async () => {
  runManually.mockResolvedValue({ status: "ok" });
  const user = userEvent.setup();
  show();
  await user.keyboard("{Control>}k{/Control}");
  await user.keyboard("hydrate");
  await user.click(await screen.findByRole("option", { name: /Aktion ausführen: Hydrate/ }));
  await waitFor(() => expect(runManually).toHaveBeenCalledWith("a1"));
  await waitFor(() => expect(toastApi.success).toHaveBeenCalled());
});

it("meldet einen Fehler der Aktion als Toast", async () => {
  runManually.mockRejectedValue(new Error("kaputt"));
  const user = userEvent.setup();
  show();
  await user.keyboard("{Control>}k{/Control}");
  await user.keyboard("hydrate");
  await user.click(await screen.findByRole("option", { name: /Hydrate/ }));
  await waitFor(() => expect(toastApi.error).toHaveBeenCalledWith("kaputt"));
});

it("Strg+Zahl öffnet Seiten, Strg+Komma die Einstellungen", async () => {
  const user = userEvent.setup();
  show();
  await user.keyboard("{Control>}2{/Control}");
  expect(screen.getByTestId("where")).toHaveTextContent("/commands");
  await user.keyboard("{Control>},{/Control}");
  expect(screen.getByTestId("where")).toHaveTextContent("/settings");
});

it("Strg+Umschalt+L schaltet den Streamer-Modus", async () => {
  const user = userEvent.setup();
  show();
  await user.keyboard("{Control>}{Shift>}l{/Shift}{/Control}");
  expect(useUiStore.getState().streamerMode).toBe(true);
});

it("? öffnet die Hilfe, im Eingabefeld aber nicht", async () => {
  const user = userEvent.setup();
  show();
  await user.click(screen.getByLabelText("Feld"));
  await user.keyboard("?");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await user.click(document.body);
  await user.keyboard("?");
  expect(await screen.findByRole("dialog", { name: "Tastenkürzel" })).toBeInTheDocument();
});

it("ist im Einrichtungsassistenten aus", async () => {
  const user = userEvent.setup();
  show(true);
  await user.keyboard("{Control>}k{/Control}");
  await user.keyboard("{Control>}2{/Control}");
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  expect(screen.getByTestId("where")).toHaveTextContent("/");
  expect(screen.getByTestId("where")).not.toHaveTextContent("/commands");
});

it("stört keinen fremden Dialog", async () => {
  const user = userEvent.setup();
  render(
    <LanguageProvider>
      <ThemeProvider>
        <MemoryRouter>
          <div role="dialog" aria-label="Fremd" />
          <Where />
          <GlobalHotkeys disabled={false} />
        </MemoryRouter>
      </ThemeProvider>
    </LanguageProvider>,
  );
  await user.keyboard("{Control>}k{/Control}");
  await user.keyboard("{Control>}2{/Control}");
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  expect(screen.getByTestId("where")).toHaveTextContent("/");
});
