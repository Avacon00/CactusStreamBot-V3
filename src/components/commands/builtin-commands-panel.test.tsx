// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { resolveBuiltinPolicies } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { getPolicies, savePolicies } = vi.hoisted(() => ({ getPolicies: vi.fn(), savePolicies: vi.fn() }));
vi.mock("@/services/commands/builtin-policies", () => ({ getBuiltinPolicies: getPolicies, saveBuiltinPolicies: savePolicies }));

import { BuiltinCommandsPanel } from "./builtin-commands-panel";

function show() {
  return render(<LanguageProvider><MemoryRouter><BuiltinCommandsPanel /></MemoryRouter></LanguageProvider>);
}

describe("BuiltinCommandsPanel", () => {
  beforeEach(() => {
    localStorage.setItem(LANG_STORAGE_KEY, "de");
    getPolicies.mockReset().mockResolvedValue(resolveBuiltinPolicies(undefined));
    savePolicies.mockReset().mockResolvedValue(undefined);
    // Radix Select braucht diese DOM-Funktionen
    const proto = Element.prototype as Element & { hasPointerCapture?: () => boolean; setPointerCapture?: () => void; releasePointerCapture?: () => void; scrollIntoView?: () => void };
    proto.hasPointerCapture ??= () => false;
    proto.setPointerCapture ??= () => {};
    proto.releasePointerCapture ??= () => {};
    proto.scrollIntoView ??= () => {};
  });
  afterEach(() => {
    cleanup();
    localStorage.removeItem(LANG_STORAGE_KEY);
  });

  it("shows the fourteen editable commands with today's rules and the two that live in their own settings", async () => {
    show();
    const list = within(await screen.findByTestId("builtin-commands"));
    expect(await screen.findByRole("switch", { name: "!clip aktiviert" })).toBeChecked();
    expect(screen.getByRole("combobox", { name: "Mindestrolle für !marker" })).toHaveTextContent("Moderator:in");
    expect(screen.getByRole("combobox", { name: "Mindestrolle für !clip" })).toHaveTextContent("Alle");
    expect(screen.getByRole("spinbutton", { name: "Cooldown in Sekunden für !vote" })).toHaveValue(5);
    expect(screen.getAllByRole("switch")).toHaveLength(14);
    for (const id of ["tts", "sr"]) {
      const row = list.getByTestId(`builtin-${id}`);
      expect(within(row).getByText("Verwaltet unter")).toBeVisible();
      expect(within(row).queryByRole("switch")).not.toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "Befehlsregeln speichern" })).toBeDisabled();
  });

  it("saves exactly the changed rules and confirms", async () => {
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("switch", { name: "!clip aktiviert" }));
    const cooldown = screen.getByRole("spinbutton", { name: "Cooldown in Sekunden für !marker" });
    await user.clear(cooldown);
    await user.type(cooldown, "10");
    const save = screen.getByRole("button", { name: "Befehlsregeln speichern" });
    expect(save).toBeEnabled();
    await user.click(save);
    expect(savePolicies).toHaveBeenCalledTimes(1);
    const saved = savePolicies.mock.calls[0]![0];
    expect(saved.clip.enabled).toBe(false);
    expect(saved.marker.cooldownSeconds).toBe(10);
    expect(saved.raid).toEqual(resolveBuiltinPolicies(undefined).raid);
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Befehlsregeln speichern" })).toBeDisabled());
  });

  it("changes the minimum role through the select", async () => {
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("combobox", { name: "Mindestrolle für !clip" }));
    await user.click(await screen.findByRole("option", { name: "Moderator:in" }));
    await user.click(screen.getByRole("button", { name: "Befehlsregeln speichern" }));
    expect(savePolicies.mock.calls[0]![0].clip.userLevel).toBe("moderator");
  });

  it("keeps the draft and stays dirty when saving fails", async () => {
    savePolicies.mockRejectedValue(new Error("db locked"));
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("switch", { name: "!raid aktiviert" }));
    await user.click(screen.getByRole("button", { name: "Befehlsregeln speichern" }));
    await vi.waitFor(() => expect(savePolicies).toHaveBeenCalled());
    expect(screen.getByRole("switch", { name: "!raid aktiviert" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Befehlsregeln speichern" })).toBeEnabled();
  });
});
