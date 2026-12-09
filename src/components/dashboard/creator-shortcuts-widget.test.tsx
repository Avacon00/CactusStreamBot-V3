// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
import { CreatorShortcutsWidget } from "./creator-shortcuts-widget";

afterEach(() => { cleanup(); invoke.mockReset(); });

it("öffnet ein gespeichertes Ziel per ID und bietet bei fehlendem Browser die Einrichtung an", async () => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  invoke.mockImplementation(async (cmd) => {
    if (cmd === "launcher_config") return { defaultBrowser: null, entries: [{ id: "web-1", name: "Instagram", icon: "instagram", target: { kind: "web", url: "https://instagram.com", browser: null } }] };
    throw { kind: "not-found", message: "launcher-browser-missing", retryable: false };
  });
  render(<LanguageProvider><MemoryRouter><CreatorShortcutsWidget /></MemoryRouter></LanguageProvider>);
  await userEvent.click(await screen.findByRole("button", { name: "Instagram" }));
  expect(invoke).toHaveBeenCalledWith("launcher_open", { id: "web-1", channel: null });
  expect(await screen.findByRole("alert")).toHaveTextContent("Browser");
  expect(screen.getByRole("link", { name: "Creator-Schnellzugriff bearbeiten" }))
    .toHaveAttribute("href", "/settings/localControl?focus=creator-shortcuts");
});
