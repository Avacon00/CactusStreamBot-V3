// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { remote, settings } = vi.hoisted(() => ({
  remote: {
    status: vi.fn(), detectIp: vi.fn(), start: vi.fn(), stop: vi.fn(), setPermissions: vi.fn(),
    pairing: vi.fn(), sessions: vi.fn(), revoke: vi.fn(), log: vi.fn(),
  },
  settings: { getAll: vi.fn(), setMany: vi.fn() },
}));
vi.mock("@/services/devices/remote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/devices/remote")>();
  return { ...actual, remoteService: remote };
});
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: settings }));

import { RemoteCard } from "./remote-card";

const off = { running: false, address: null, url: null, sound: false, clipMarker: false, sessions: 0, codeActive: false };
const on = { running: true, address: "192.168.1.20:18485", url: "http://192.168.1.20:18485/", sound: true, clipMarker: false, sessions: 0, codeActive: false };

function show() {
  return render(
    <LanguageProvider>
      <RemoteCard />
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  vi.clearAllMocks();
  settings.getAll.mockResolvedValue({});
  settings.setMany.mockResolvedValue(undefined);
  remote.status.mockResolvedValue(off);
  remote.detectIp.mockResolvedValue("192.168.1.20");
  remote.sessions.mockResolvedValue([]);
  remote.log.mockResolvedValue([]);
  remote.start.mockResolvedValue(on);
  remote.stop.mockResolvedValue(off);
  remote.setPermissions.mockResolvedValue(on);
  remote.revoke.mockResolvedValue(1);
  remote.pairing.mockResolvedValue({ code: "ABCD-EFGH", url: "http://192.168.1.20:18485/#code=ABCD-EFGH", expiresAtMs: Date.now() + 300_000 });
});
afterEach(cleanup);

it("zeigt die Warnung zu HTTP und hat alle Freigaben standardmäßig aus", async () => {
  show();
  expect(await screen.findByText(/nicht verschlüsselt/)).toBeInTheDocument();
  expect(screen.getByRole("switch", { name: "Sounds abspielen" })).not.toBeChecked();
  expect(screen.getByRole("switch", { name: "Clip erstellen und Marker setzen" })).not.toBeChecked();
  expect(screen.queryByTestId("remote-code")).not.toBeInTheDocument();
});

it("schlägt die erkannte Adresse vor und lehnt andere als private ab", async () => {
  show();
  const input = await screen.findByLabelText("Adresse dieses PCs im Heimnetz");
  await waitFor(() => expect(input).toHaveValue("192.168.1.20"));
  fireEvent.change(input, { target: { value: "8.8.8.8" } });
  expect(screen.getByRole("alert")).toHaveTextContent(/keine private/);
  expect(screen.getByRole("button", { name: "Einschalten" })).toBeDisabled();
  fireEvent.change(input, { target: { value: "0.0.0.0" } });
  expect(screen.getByRole("button", { name: "Einschalten" })).toBeDisabled();
});

it("Einschalten speichert die Adresse und startet mit den gewählten Freigaben", async () => {
  const user = userEvent.setup();
  show();
  await waitFor(() => expect(screen.getByLabelText("Adresse dieses PCs im Heimnetz")).toHaveValue("192.168.1.20"));
  await user.click(screen.getByRole("switch", { name: "Sounds abspielen" }));
  await waitFor(() => expect(settings.setMany).toHaveBeenCalledWith([["devices.remote.sound", true]]));
  await user.click(screen.getByRole("button", { name: "Einschalten" }));
  await waitFor(() => expect(remote.start).toHaveBeenCalledWith("192.168.1.20", true, false));
  expect(settings.setMany).toHaveBeenCalledWith([["devices.remote.bindHost", "192.168.1.20"]]);
});

it("im Betrieb: Freigabe ändert sofort die Rechte im Listener, Koppeln zeigt QR-Code und Code", async () => {
  remote.status.mockResolvedValue(on);
  const user = userEvent.setup();
  show();
  expect(await screen.findByText("http://192.168.1.20:18485/")).toBeInTheDocument();
  await user.click(screen.getByRole("switch", { name: "Clip erstellen und Marker setzen" }));
  await waitFor(() => expect(remote.setPermissions).toHaveBeenCalledWith(false, true));
  await user.click(screen.getByRole("button", { name: "Handy koppeln" }));
  expect(await screen.findByTestId("remote-code")).toHaveTextContent("ABCD-EFGH");
  expect(screen.getByRole("img", { name: "QR-Code zum Koppeln des Handys" })).toBeInTheDocument();
});

it("zeigt gekoppelte Geräte und das Protokoll; Beenden und Alle beenden rufen den Listener", async () => {
  remote.status.mockResolvedValue({ ...on, sessions: 1 });
  remote.sessions.mockResolvedValue([{ id: "abcd1234", ip: "192.168.1.50", ageSecs: 600, idleSecs: 120 }]);
  remote.log.mockResolvedValue([{ atMs: Date.now(), kind: "action", detail: "sound abc", ip: "192.168.1.50" }]);
  const user = userEvent.setup();
  show();
  const list = await screen.findByRole("list", { name: "Gekoppelte Geräte" });
  expect(within(list).getByText("192.168.1.50")).toBeInTheDocument();
  expect(screen.getByRole("list", { name: "Protokoll" })).toHaveTextContent("Befehl");
  await user.click(screen.getByRole("button", { name: "Gerät 192.168.1.50 beenden" }));
  await waitFor(() => expect(remote.revoke).toHaveBeenCalledWith("abcd1234"));
  await user.click(screen.getByRole("button", { name: "Alle beenden" }));
  await waitFor(() => expect(remote.revoke).toHaveBeenCalledWith());
});

it("Ausschalten stoppt den Listener", async () => {
  remote.status.mockResolvedValue(on);
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Ausschalten" }));
  await waitFor(() => expect(remote.stop).toHaveBeenCalled());
});
