// @vitest-environment jsdom
/** Stream-Deck-Anleitung: Der Knopf öffnet den mitgelieferten Plugin-Ordner direkt. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const mocks = vi.hoisted(() => ({ openPath: vi.fn(), toastError: vi.fn() }));
vi.mock("@/services/app", () => ({ appService: { openPath: mocks.openPath } }));
vi.mock("@/components/ui/toast", () => ({ toast: { error: mocks.toastError } }));

import { DeckInstructions } from "./deck-instructions";

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.setItem(LANG_STORAGE_KEY, "de");
});
afterEach(cleanup);

function renderIt() {
  render(
    <LanguageProvider>
      <DeckInstructions />
    </LanguageProvider>,
  );
}

describe("DeckInstructions", () => {
  it("öffnet den mitgelieferten Plugin-Ordner", async () => {
    mocks.openPath.mockResolvedValue(undefined);
    renderIt();
    expect(screen.getByText(/com\.cactusstreambot\.deck\.sdPlugin/)).toBeVisible();
    await userEvent.setup().click(screen.getByRole("button", { name: "Plugin-Ordner öffnen" }));
    expect(mocks.openPath).toHaveBeenCalledWith("streamdeck");
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("sagt ehrlich Bescheid, wenn das Plugin in dieser Installation fehlt", async () => {
    mocks.openPath.mockRejectedValue(new Error("unknown path kind: streamdeck"));
    renderIt();
    await userEvent.setup().click(screen.getByRole("button", { name: "Plugin-Ordner öffnen" }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining("Plugin-Ordner nicht gefunden")));
  });
});
