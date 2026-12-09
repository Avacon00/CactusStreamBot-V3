// @vitest-environment jsdom
/**
 * Befund Generalprobe 16.11.2026: Passwort eingetippt, direkt „Verbinden" —
 * der Login scheiterte mit „OBS requires a password", weil „Verbinden" nur
 * das GESPEICHERTE Passwort las. Jetzt speichert „Verbinden" vorher.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LanguageProvider } from "@/i18n/i18n-provider";

const TEST_PASSWORD = "test-only-password";

const { calls, settingsRepo, securityService, obsClient } = vi.hoisted(() => {
  const calls: string[] = [];
  return {
    calls,
    settingsRepo: {
      getAll: vi.fn(async () => ({ "obs.host": "127.0.0.1", "obs.port": 4455, "obs.enabled": false })),
      setMany: vi.fn(async () => {
        calls.push("save-settings");
      }),
      set: vi.fn(async () => undefined),
    },
    securityService: {
      listSecretKeys: vi.fn(async () => []),
      decryptSecret: vi.fn(async (): Promise<string | null> => null),
      status: vi.fn(async () => ({ enabled: false, locked: false })),
      encryptSecret: vi.fn(async (key: string, _value?: string) => {
        calls.push(`encrypt:${key}`);
      }),
    },
    obsClient: {
      connect: vi.fn(async () => {
        calls.push("connect");
      }),
      disconnect: vi.fn(async () => undefined),
    },
  };
});
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo }));
vi.mock("@/services/security", () => ({ securityService }));
vi.mock("@/services/obs/client", () => ({ obsClient }));
vi.mock("@/services/obs/audio-source", () => ({ obsAudioService: {} }));

import { ObsSection } from "./obs-section";

function renderSection() {
  return render(
    <MemoryRouter>
      <LanguageProvider>
        <TooltipProvider>
          <ObsSection />
        </TooltipProvider>
      </LanguageProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  calls.length = 0;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("Verbinden speichert ein frisch eingetipptes Passwort vor dem Login", async () => {
  renderSection();
  await waitFor(() => expect(settingsRepo.getAll).toHaveBeenCalled());
  await userEvent.type(screen.getByLabelText(/passwort|password/i), TEST_PASSWORD);
  await userEvent.click(screen.getByRole("button", { name: /^jetzt mit obs verbinden$|^connect to obs now$/i }));
  await waitFor(() => expect(obsClient.connect).toHaveBeenCalledTimes(1));
  expect(securityService.encryptSecret).toHaveBeenCalledWith("obs.password", TEST_PASSWORD);
  expect(calls.indexOf("encrypt:obs.password")).toBeLessThan(calls.indexOf("connect"));
});

it("ohne Änderungen verbindet Verbinden direkt, ohne erneut zu speichern", async () => {
  renderSection();
  await waitFor(() => expect(settingsRepo.getAll).toHaveBeenCalled());
  await userEvent.click(await screen.findByRole("button", { name: /^jetzt mit obs verbinden$|^connect to obs now$/i }));
  await waitFor(() => expect(obsClient.connect).toHaveBeenCalledTimes(1));
  expect(securityService.encryptSecret).not.toHaveBeenCalled();
  expect(settingsRepo.setMany).not.toHaveBeenCalled();
});

async function saveNewEndpointAndPassword() {
  renderSection();
  const host = screen.getByLabelText(/host|adresse/i);
  await waitFor(() => expect(host).toHaveValue("127.0.0.1"));
  await userEvent.clear(host);
  await userEvent.type(host, "studio.local");
  await userEvent.type(screen.getByLabelText(/passwort|password/i), TEST_PASSWORD);
  await userEvent.click(screen.getByRole("button", { name: /^(speichern|save)$/i }));
}

it("speichert keine neue Adresse, wenn das Passwort nicht gespeichert werden kann", async () => {
  securityService.encryptSecret.mockRejectedValueOnce(new Error("locked"));
  await saveNewEndpointAndPassword();
  await waitFor(() => expect(securityService.encryptSecret).toHaveBeenCalledTimes(1));
  expect(settingsRepo.setMany).not.toHaveBeenCalled();
});

it("stellt das bisherige Passwort wieder her, wenn die Adresse nicht gespeichert werden kann", async () => {
  securityService.decryptSecret.mockResolvedValueOnce("old-test-password");
  settingsRepo.setMany.mockRejectedValueOnce(new Error("disk full"));
  await saveNewEndpointAndPassword();
  await waitFor(() => expect(securityService.encryptSecret).toHaveBeenLastCalledWith("obs.password", "old-test-password"));
});

it("lokale Replays über !clip sind standardmäßig der Moderation vorbehalten und lassen sich umstellen", async () => {
  renderSection();
  const group = await screen.findByRole("radiogroup", { name: /!clip/ });
  await waitFor(() => expect(within(group).getByRole("radio", { name: /moderator/i })).toBeChecked());
  await userEvent.click(within(group).getByRole("radio", { name: /^(alle|everyone)$/i }));
  expect(settingsRepo.set).toHaveBeenCalledExactlyOnceWith("obs.replayOnClipMinRole", "everyone");
  await waitFor(() => expect(within(group).getByRole("radio", { name: /^(alle|everyone)$/i })).toBeChecked());
});
