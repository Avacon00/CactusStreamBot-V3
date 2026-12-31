// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const vault = vi.hoisted(() => ({ status: vi.fn(), unlock: vi.fn(), onAvailable: vi.fn((_listener: () => void) => () => {}) }));
vi.mock("@/services/security", () => ({ securityService: vault }));

const { updates, app } = vi.hoisted(() => ({
  updates: { status: vi.fn(), check: vi.fn(), install: vi.fn(), restart: vi.fn(), onProgress: vi.fn() },
  app: { openExternalUrl: vi.fn() },
}));
vi.mock("@/services/updates", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/updates")>();
  return { ...actual, updatesService: updates };
});
vi.mock("@/services/app", () => ({ appService: app }));

import { UpdateCard } from "./update-card";

const info = { version: "3.1.0", currentVersion: "3.0.0-alpha.0", notes: "Neue Statistik", published: null };

function show() {
  return render(
    <LanguageProvider>
      <UpdateCard />
    </LanguageProvider>,
  );
}

beforeEach(() => {
  for (const key of ["auto", "alpha", "skip"]) localStorage.removeItem("updates." + key);
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  vi.clearAllMocks();
  vault.status.mockResolvedValue({ enabled: false, locked: false });
  updates.status.mockResolvedValue({ configured: true, canSelfInstall: true, currentVersion: "3.0.0-alpha.0" });
  updates.check.mockResolvedValue(null);
  updates.install.mockResolvedValue(undefined);
  updates.restart.mockResolvedValue(undefined);
  updates.onProgress.mockResolvedValue(() => undefined);
  app.openExternalUrl.mockResolvedValue(undefined);
});
afterEach(cleanup);

it("ruft beim Öffnen nichts ab: geprüft wird nur auf Klick", async () => {
  show();
  await screen.findByRole("button", { name: "Nach Updates suchen" });
  expect(updates.check).not.toHaveBeenCalled();
});

it("ohne eingerichteten Schlüssel gibt es keinen Suchen-Knopf, sondern einen ehrlichen Hinweis", async () => {
  updates.status.mockResolvedValue({ configured: false, canSelfInstall: true, currentVersion: "3.0.0-alpha.0" });
  show();
  expect(await screen.findByText(/noch nicht eingerichtet/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Nach Updates suchen" })).not.toBeInTheDocument();
});

it("meldet, wenn die Version aktuell ist", async () => {
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Nach Updates suchen" }));
  expect(await screen.findByText("Du hast die neueste Version.")).toBeInTheDocument();
});

it("eine neue Version wird erst nach Bestätigung installiert, danach gibt es den Neustart-Knopf", async () => {
  updates.check.mockResolvedValue(info);
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Nach Updates suchen" }));
  expect(await screen.findByText("Neue Version 3.1.0 ist verfügbar.")).toBeInTheDocument();
  expect(screen.getByText("Neue Statistik")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Herunterladen und installieren" }));
  expect(updates.install).not.toHaveBeenCalled();
  expect(await screen.findByText("Version 3.1.0 installieren?")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Installieren" }));
  await waitFor(() => expect(updates.install).toHaveBeenCalledTimes(1));
  expect(await screen.findByText(/Version 3\.1\.0 ist installiert/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Jetzt neu starten" }));
  expect(updates.restart).toHaveBeenCalled();
});

it("Abbrechen im Bestätigungsdialog installiert nichts", async () => {
  updates.check.mockResolvedValue(info);
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Nach Updates suchen" }));
  await user.click(await screen.findByRole("button", { name: "Herunterladen und installieren" }));
  await user.click(await screen.findByRole("button", { name: "Abbrechen" }));
  expect(updates.install).not.toHaveBeenCalled();
});

it("ein .deb kann sich nicht selbst ersetzen: Hinweis und Link zu den Veröffentlichungen statt Installieren", async () => {
  updates.status.mockResolvedValue({ configured: true, canSelfInstall: false, currentVersion: "3.0.0-alpha.0" });
  updates.check.mockResolvedValue(info);
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Nach Updates suchen" }));
  expect(await screen.findByText(/kann sich nicht selbst ersetzen/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Herunterladen und installieren" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Veröffentlichungen öffnen" }));
  expect(app.openExternalUrl).toHaveBeenCalledWith("https://github.com/Avacon00/CactusStreamBot-V3/releases");
});

it("Fehler werden ehrlich benannt: noch keine Veröffentlichung, Netz, ungültige Signatur", async () => {
  const user = userEvent.setup();
  show();
  const button = await screen.findByRole("button", { name: "Nach Updates suchen" });
  for (const [message, text] of [
    ["update-no-release: nothing", /noch keine veröffentlichte Version/],
    ["update-network: down", /nicht erreichbar/],
    ["update-signature: bad", /Signatur des Updates ist ungültig/],
  ] as const) {
    updates.check.mockRejectedValueOnce(new Error(message));
    await user.click(button);
    expect(await screen.findByText(text)).toBeInTheDocument();
  }
});

it("zeigt den Fortschritt, während installiert wird", async () => {
  updates.check.mockResolvedValue(info);
  let push: (p: { downloaded: number; total: number | null }) => void = () => undefined;
  updates.onProgress.mockImplementation(async (h: typeof push) => {
    push = h;
    return () => undefined;
  });
  let finish: () => void = () => undefined;
  updates.install.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Nach Updates suchen" }));
  await user.click(await screen.findByRole("button", { name: "Herunterladen und installieren" }));
  await user.click(await screen.findByRole("button", { name: "Installieren" }));
  await waitFor(() => expect(updates.install).toHaveBeenCalled());
  push({ downloaded: 50, total: 200 });
  expect(await screen.findByText(/25 %/)).toBeInTheDocument();
  finish();
  expect(await screen.findByText(/ist installiert/)).toBeInTheDocument();
});

it("die portable Ausgabe erklärt, wie man von Hand aktualisiert", async () => {
  updates.status.mockResolvedValue({ configured: true, canSelfInstall: false, portable: true, currentVersion: "3.0.0-alpha.0" });
  updates.check.mockResolvedValue(info);
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Nach Updates suchen" }));
  expect(await screen.findByText(/Dein Ordner „data“ bleibt dabei erhalten/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Herunterladen und installieren" })).not.toBeInTheDocument();
});

it("speichert den stabilen Kanal und überspringt nur automatische Hinweise", async () => {
  const user = userEvent.setup();
  updates.check.mockResolvedValue(info);
  show();
  await user.click(await screen.findByRole("checkbox", { name: /Alpha-Versionen/ }));
  await user.click(screen.getByRole("button", { name: "Nach Updates suchen" }));
  expect(updates.check).toHaveBeenCalledWith(false);
  await user.click(await screen.findByRole("button", { name: "Version überspringen" }));
  expect(localStorage.getItem("updates.skip")).toBe(info.version);
  expect(updates.install).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Nach Updates suchen" }));
  expect(await screen.findByText("Neue Statistik")).toBeInTheDocument();
});

it.each(["yes", "no", "skip"])("Startprüfung %s installiert nie still", async (mode) => {
  vi.useFakeTimers();
  try {
    localStorage.setItem("updates.auto", mode === "no" ? "no" : "yes");
    if (mode === "skip") localStorage.setItem("updates.skip", info.version);
    updates.check.mockResolvedValue(info);
    const { act } = await import("@testing-library/react");
    await act(async () => { render(<LanguageProvider><UpdateCard startup /></LanguageProvider>); });
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(updates.check).toHaveBeenCalledTimes(mode === "no" ? 0 : 1);
    expect(Boolean(screen.queryByText("Neue Statistik"))).toBe(mode === "yes");
    expect(updates.install).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it("wartet beim Start auch nach Später bis zur Entsperrung", async () => {
  const { act } = await import("@testing-library/react");
  vi.useFakeTimers();
  try {
    let available!: () => void;
    vault.onAvailable.mockImplementationOnce((listener: () => void) => { available = listener; return () => {}; });
    vault.status.mockResolvedValue({ enabled: true, locked: true });
    await act(async () => { render(<LanguageProvider><UpdateCard startup /></LanguageProvider>); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(updates.check).not.toHaveBeenCalled();
    vault.status.mockResolvedValue({ enabled: true, locked: false });
    await act(async () => { available(); available(); await vi.advanceTimersByTimeAsync(8000); });
    expect(updates.check).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it("sucht manuell erst nach erfolgreicher Passworteingabe", async () => {
  vault.status.mockResolvedValue({ enabled: true, locked: true });
  vault.unlock.mockRejectedValueOnce(new Error("wrong-password")).mockResolvedValueOnce({});
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Nach Updates suchen" }));
  await user.type(await screen.findByLabelText("Passwort"), "test");
  await user.click(screen.getByRole("button", { name: "Entsperren" }));
  expect(updates.check).not.toHaveBeenCalled();
  vault.status.mockResolvedValue({ enabled: true, locked: false });
  await user.click(screen.getByRole("button", { name: "Entsperren" }));
  await waitFor(() => expect(updates.check).toHaveBeenCalledTimes(1));
});
