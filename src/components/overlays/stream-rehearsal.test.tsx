// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { runRehearsalStep } from "@/services/overlays/rehearsal";
import { StreamRehearsal } from "./stream-rehearsal";

vi.mock("@/services/overlays/rehearsal", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/overlays/rehearsal")>(),
  runRehearsalStep: vi.fn(),
}));

afterEach(() => {
  cleanup();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

it("klappt den Probelauf ein und erhält die laufende Vorschau beim Wiederöffnen", async () => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  let finishStep!: (result: null) => void;
  const step = new Promise<null>(resolve => { finishStep = resolve; });
  vi.mocked(runRehearsalStep).mockImplementationOnce(async (_step, _target, _title, _message, show) => {
    show({ url: "http://127.0.0.1:18455/preview/hype-train#rehearsal", payload: { active: true } });
    return step;
  });
  render(<LanguageProvider><StreamRehearsal available /></LanguageProvider>);
  const user = userEvent.setup();
  const toggle = screen.getByRole("button", { name: /Stream-Probelauf/ });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  await user.click(toggle);
  await user.click(screen.getByRole("button", { name: "Hype Train einzeln testen" }));
  const frame = screen.getByTitle("App-Vorschau");
  expect(frame).toBeVisible();

  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(frame).not.toBeVisible();

  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByTitle("App-Vorschau")).toBe(frame);
  expect(frame).toBeVisible();
  expect(runRehearsalStep).toHaveBeenCalledOnce();

  await act(async () => finishStep(null));
  expect(screen.getByText("Probelauf beendet.")).toBeVisible();
});
