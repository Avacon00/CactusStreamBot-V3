// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { DEFAULT_ACTION_CONDITIONS, parseActionDraft, type ActionDefinition } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { store, countersRepo, commandsRepo, soundsRepo, runManually } = vi.hoisted(() => ({
  store: { items: [] as ActionDefinition[] },
  countersRepo: { list: vi.fn(), apply: vi.fn(), remove: vi.fn() },
  commandsRepo: { list: vi.fn(), listAliases: vi.fn() },
  soundsRepo: { list: vi.fn() },
  runManually: vi.fn(),
}));

const repo = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), update: vi.fn(), setEnabled: vi.fn(), remove: vi.fn(), recordRun: vi.fn() }));

vi.mock("@/services/database/repositories/actions", () => ({ actionsRepo: repo }));
vi.mock("@/services/database/repositories/counters", () => ({ countersRepo }));
vi.mock("@/services/database", () => ({ commandsRepo }));
vi.mock("@/services/database/repositories/sounds", () => ({ soundsRepo }));
vi.mock("@/hooks/use-actions", () => ({ runActionManually: runManually, invalidateActionsCache: vi.fn() }));

import ActionsPage from "./ActionsPage";
import { useActionLogStore } from "@/stores/useActionLogStore";
import { useActionsStore } from "@/stores/useActionsStore";

function make(patch: Partial<ActionDefinition> = {}): ActionDefinition {
  return {
    id: "a1",
    name: "Bits-Dank",
    enabled: true,
    trigger: { kind: "event", event: "bits", minAmount: 100 },
    conditions: { ...DEFAULT_ACTION_CONDITIONS },
    steps: [{ type: "chat", text: "Danke {user}!" }],
    runCount: 3,
    lastRunAtMs: 1,
    createdAtMs: 1,
    updatedAtMs: 1,
    ...patch,
  };
}

function show() {
  return render(
    <LanguageProvider>
      <MemoryRouter>
        <ActionsPage />
      </MemoryRouter>
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  vi.clearAllMocks();
  store.items = [];
  repo.list.mockImplementation(async () => store.items);
  repo.create.mockImplementation(async (input: unknown) => {
    const draft = parseActionDraft(input);
    const created = make({ ...draft, id: "neu", runCount: 0 });
    store.items = [...store.items, created];
    return created;
  });
  repo.update.mockImplementation(async (id: string, input: unknown) => {
    const updated = make({ ...parseActionDraft(input), id });
    store.items = store.items.map((a) => (a.id === id ? updated : a));
    return updated;
  });
  repo.setEnabled.mockResolvedValue(undefined);
  repo.remove.mockResolvedValue(true);
  countersRepo.list.mockResolvedValue([]);
  countersRepo.apply.mockResolvedValue(0);
  countersRepo.remove.mockResolvedValue(true);
  commandsRepo.list.mockResolvedValue([{ name: "discord" }]);
  commandsRepo.listAliases.mockResolvedValue([]);
  soundsRepo.list.mockResolvedValue([{ id: "s1", name: "Airhorn", enabled: true }]);
  useActionsStore.setState({ items: [], loading: false, error: null });
  useActionLogStore.getState().clear();
});

afterEach(cleanup);

it("zeigt den Leerzustand, solange es keine Aktionen gibt", async () => {
  show();
  expect(await screen.findByText("Noch keine Aktionen")).toBeVisible();
});

it("listet Aktionen mit Auslöser, Schrittzahl und Lauf-Zähler", async () => {
  store.items = [make()];
  show();
  const row = await screen.findByTestId("action-a1");
  expect(within(row).getByText("Bits-Dank")).toBeVisible();
  expect(within(row).getByText("Bits")).toBeVisible();
  expect(within(row).getByText(/Schritte: 1/)).toBeVisible();
  expect(within(row).getByText(/3× gelaufen/)).toBeVisible();
});

it("legt per Formular eine Aktion an und zeigt sie danach in der Liste", async () => {
  const user = userEvent.setup();
  show();
  await user.click((await screen.findAllByRole("button", { name: "Neue Aktion" }))[0]!);
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText("Name"), "Tod-Zähler");
  await user.type(within(dialog).getByLabelText("Befehl"), "tod");
  await user.click(within(dialog).getByLabelText("Text"));
  await user.paste("Tode: {counter:tode}");
  await user.click(within(dialog).getByRole("button", { name: "Speichern" }));
  await waitFor(() => expect(repo.create).toHaveBeenCalledTimes(1));
  const saved = parseActionDraft(repo.create.mock.calls[0]![0]);
  expect(saved.trigger).toEqual({ kind: "command", name: "tod" });
  expect(saved.steps).toEqual([{ type: "chat", text: "Tode: {counter:tode}" }]);
  expect(await screen.findByText("Tod-Zähler")).toBeVisible();
});

it("warnt bei einem Befehlsnamen, den es schon gibt, und speichert nicht", async () => {
  const user = userEvent.setup();
  show();
  await user.click((await screen.findAllByRole("button", { name: "Neue Aktion" }))[0]!);
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText("Name"), "Doppelt");
  await user.type(within(dialog).getByLabelText("Befehl"), "discord");
  await user.type(within(dialog).getByLabelText("Text"), "x");
  await user.click(within(dialog).getByRole("button", { name: "Speichern" }));
  expect(await within(dialog).findByText(/Es gibt schon einen Befehl „!discord“/)).toBeVisible();
  expect(repo.create).not.toHaveBeenCalled();
});

it("zeigt Fehler der Prüfung im Dialog, statt still zu scheitern", async () => {
  const user = userEvent.setup();
  show();
  await user.click((await screen.findAllByRole("button", { name: "Neue Aktion" }))[0]!);
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "Speichern" })); // Name fehlt
  expect(await within(dialog).findByText(/must not be empty/)).toBeVisible();
  expect(repo.create).not.toHaveBeenCalled();
});

it("Testen fragt vorher nach und startet die Aktion von Hand", async () => {
  const user = userEvent.setup();
  store.items = [make()];
  runManually.mockResolvedValue({ status: "ok" });
  show();
  await user.click(await screen.findByRole("button", { name: "Aktion Bits-Dank testen" }));
  expect(runManually).not.toHaveBeenCalled();
  const confirm = await screen.findByRole("dialog");
  expect(within(confirm).getByText(/wirklich aus/)).toBeVisible();
  await user.click(within(confirm).getByRole("button", { name: "Testen" }));
  await waitFor(() => expect(runManually).toHaveBeenCalledWith("a1"));
});

it("schaltet eine Aktion an und aus und löscht sie nach Bestätigung", async () => {
  const user = userEvent.setup();
  store.items = [make()];
  show();
  await user.click(await screen.findByRole("switch", { name: "Aktion Bits-Dank ein- oder ausschalten" }));
  await waitFor(() => expect(repo.setEnabled).toHaveBeenCalledWith("a1", false));
  await user.click(screen.getByRole("button", { name: "Aktion Bits-Dank löschen" }));
  await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Löschen" }));
  await waitFor(() => expect(repo.remove).toHaveBeenCalledWith("a1"));
  await waitFor(() => expect(screen.queryByTestId("action-a1")).not.toBeInTheDocument());
});

it("zeigt Protokoll-Einträge samt Fehlerdetails und Zähler zum Zurücksetzen", async () => {
  const user = userEvent.setup();
  countersRepo.list.mockResolvedValue([{ name: "tode", value: 7, updatedAtMs: 1 }]);
  show();
  expect(await screen.findByText("{counter:tode}")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Zähler tode zurücksetzen" }));
  await waitFor(() => expect(countersRepo.apply).toHaveBeenCalledWith("tode", "reset", 0));

  useActionLogStore.getState().push({
    id: "l1",
    actionId: "a1",
    actionName: "Bits-Dank",
    trigger: "bits",
    startedAtMs: 1_700_000_000_000,
    durationMs: 5,
    status: "partial",
    test: false,
    steps: [{ type: "sound", ok: false, detail: "sound does not exist" }],
  });
  expect(await screen.findByText(/sound does not exist/)).toBeVisible();
  expect(screen.getByText("Teilweise")).toBeVisible();
});
