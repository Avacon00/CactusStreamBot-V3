// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import de from "@/languages/de.json";
import { useUiStore } from "@/stores/useUiStore";
import { BackupSection } from "./backup-section";

const { restore, verify, create, toastError, listed } = vi.hoisted(() => ({
  restore: vi.fn(), verify: vi.fn(), create: vi.fn(), toastError: vi.fn(), listed: { includeSecrets: false },
}));
vi.mock("@/components/ui/toast", () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock("@/services/backup", () => ({
  backupService: {
    list: async () => [{
      path: "/backup/cactus.json", createdAt: "2026-11-12T00:00:00Z", sha256: "fixture", sizeBytes: 512, version: "3",
      includeSecrets: listed.includeSecrets,
    }],
    restore,
    verify,
    create,
    openDir: vi.fn(),
  },
}));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll: async () => ({}) } }));

afterEach(() => {
  listed.includeSecrets = false;
  restore.mockReset();
  toastError.mockReset();
  useUiStore.setState({ streamerMode: false });
  cleanup();
});

it("Teil-Restore zeigt ausgelassene und fehlgeschlagene Einträge bis zum manuellen Neuladen", async () => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  restore.mockResolvedValue({ restored: ["settings: 2 rows"], skipped: ["secrets: missing password"], failed: ["commands: rollback"], origin: "verified" });
  render(<LanguageProvider><TooltipProvider><BackupSection /></TooltipProvider></LanguageProvider>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: de.settings.backup.list.restore }));
  const dialog = screen.getByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: de.settings.backup.restore.run }));

  expect(restore).toHaveBeenCalledExactlyOnceWith("/backup/cactus.json", { policy: "preserve", password: undefined });
  expect(await screen.findByText("Einstellungen: 2")).toBeVisible();
  expect(screen.getByText("secrets: missing password")).toBeVisible();
  expect(screen.getByText("commands: rollback")).toBeVisible();
  expect(screen.getByRole("button", { name: de.settings.backup.restore.reload })).toBeEnabled();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("Altbackup ohne Herkunftssignatur wird ehrlich als ungeprüft ausgewiesen", async () => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  restore.mockResolvedValue({ restored: ["settings: 1 rows"], skipped: [], failed: [], origin: "absent" });
  render(<LanguageProvider><TooltipProvider><BackupSection /></TooltipProvider></LanguageProvider>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: de.settings.backup.list.restore }));
  const dialog = screen.getByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: de.settings.backup.restore.run }));

  // Der Report muss den ungeprüften Herkunftsstatus sichtbar machen (Befund 13.11.).
  expect(await screen.findByText(de.settings.backup.restore.originAbsent)).toBeVisible();
  expect(screen.queryByText(de.settings.backup.restore.originVerified)).not.toBeInTheDocument();
});

it("zeigt Badge bei ungültiger Herkunft und maskiert lokale Dateipfade im Streamer-Modus", async () => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  verify.mockResolvedValue({
    ok: false,
    sha256: "abc",
    errors: ["origin invalid"],
    origin: "invalid",
  });
  restore.mockResolvedValue({
    restored: [],
    skipped: [],
    failed: ["media: /home/streamer/sounds/secret.mp3 — file missing"],
    origin: "verified",
  });
  useUiStore.setState({ streamerMode: true });

  render(<LanguageProvider><TooltipProvider><BackupSection /></TooltipProvider></LanguageProvider>);
  const user = userEvent.setup();

  await user.click(await screen.findByRole("button", { name: de.settings.backup.list.verify }));
  expect(await screen.findByText(de.settings.backup.list.originInvalid)).toBeVisible();

  await user.click(screen.getByRole("button", { name: de.settings.backup.list.restore }));
  const dialog = screen.getByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: de.settings.backup.restore.run }));

  expect(await screen.findByText("media: •••• — file missing")).toBeVisible();
  expect(screen.queryByText(/\/home\/streamer/)).not.toBeInTheDocument();
});

it("sichert manuell ohne Secrets und exportiert das Vollbackup nur mit Passwort", async () => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  create.mockReset().mockResolvedValue({ path: "/backup/neu.json" });
  const user = userEvent.setup();
  render(<LanguageProvider><TooltipProvider><BackupSection /></TooltipProvider></LanguageProvider>);

  await user.click(await screen.findByRole("button", { name: de.settings.backup.manual.run }));
  expect(create).toHaveBeenLastCalledWith({ includeSecrets: false, password: undefined });

  const exportButton = screen.getByRole("button", { name: de.settings.backup.encrypted.run });
  expect(exportButton).toBeDisabled();
  const field = screen.getByLabelText(de.settings.backup.create.password);
  // Elf Zeichen reichen nicht: Mindestlänge 12 (Rust prüft dasselbe).
  await user.type(field, "Gehe1mnis!1");
  expect(exportButton).toBeDisabled();
  await user.type(field, "x");
  expect(exportButton).toBeEnabled();
  await user.click(exportButton);
  expect(create).toHaveBeenLastCalledWith({ includeSecrets: true, password: "Gehe1mnis!1x" });
  expect(await screen.findByDisplayValue("")).toBeVisible();
});

it("Sicherung mit abgelöster Signatur wird als eingeschränkt wiederhergestellt ausgewiesen", async () => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  verify.mockResolvedValue({ ok: true, sha256: "abc", errors: [], origin: "legacy" });
  restore.mockResolvedValue({ restored: ["commands: 1 rows"], skipped: [], failed: [], origin: "legacy" });
  const user = userEvent.setup();
  render(<LanguageProvider><TooltipProvider><BackupSection /></TooltipProvider></LanguageProvider>);

  await user.click(await screen.findByRole("button", { name: de.settings.backup.list.verify }));
  expect(await screen.findByText(de.settings.backup.list.originLegacy)).toBeVisible();

  await user.click(screen.getByRole("button", { name: de.settings.backup.list.restore }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: de.settings.backup.restore.run }));
  expect(await screen.findByText(de.settings.backup.restore.originLegacy)).toBeVisible();
  expect(screen.queryByText(de.settings.backup.restore.originVerified)).not.toBeInTheDocument();
});

it("lässt den Dialog nach falschem Passwort offen und bietet den Weg ohne Zugangsdaten an", async () => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  listed.includeSecrets = true;
  restore.mockRejectedValueOnce(new Error("backup-wrong-password: restore aborted, nothing was changed"));
  restore.mockResolvedValue({ restored: ["settings: 2 rows"], skipped: [], failed: [], origin: "verified" });
  render(<LanguageProvider><TooltipProvider><BackupSection /></TooltipProvider></LanguageProvider>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: de.settings.backup.list.restore }));
  const dialog = screen.getByRole("dialog");
  const run = within(dialog).getByRole("button", { name: de.settings.backup.restore.run });
  expect(run).toBeDisabled();

  await user.type(within(dialog).getByLabelText(de.settings.backup.create.password), "tippfehler");
  await user.click(run);
  expect(toastError).toHaveBeenCalledWith(de.settings.backup.restore.wrongPassword);
  expect(screen.getByRole("dialog")).toBeInTheDocument();

  await user.click(within(dialog).getByRole("checkbox", { name: de.settings.backup.restore.withoutSecrets }));
  await user.click(run);
  expect(restore).toHaveBeenLastCalledWith("/backup/cactus.json", { policy: "preserve", password: undefined });
  expect(await screen.findByText("Einstellungen: 2")).toBeVisible();
});

it("sperrt beide Exporte bis zum Ende und gibt sie nach Fehler wieder frei", async () => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  let fail!: (error: Error) => void;
  create.mockReset().mockReturnValue(new Promise((_, reject) => { fail = reject; }));
  const user = userEvent.setup();
  render(<LanguageProvider><TooltipProvider><BackupSection /></TooltipProvider></LanguageProvider>);
  const manual = await screen.findByRole("button", { name: de.settings.backup.manual.run });
  const full = screen.getByRole("button", { name: de.settings.backup.encrypted.run });
  await user.type(screen.getByLabelText(de.settings.backup.create.password), "test-password");
  await user.dblClick(manual);
  expect(manual).toBeDisabled();
  expect(full).toBeDisabled();
  expect(create).toHaveBeenCalledTimes(1);
  fail(new Error("disk full"));
  await vi.waitFor(() => expect(full).toBeEnabled());
  expect(manual).toBeEnabled();
});
