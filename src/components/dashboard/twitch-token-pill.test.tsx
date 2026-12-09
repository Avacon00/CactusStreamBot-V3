// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useTwitchTokenStore } from "@/stores/useTwitchTokenStore";
import { TwitchTokenPill } from "./twitch-token-pill";

const NOW = Date.UTC(2026, 10, 16, 20, 0, 0);

function renderPill() {
  return render(
    <MemoryRouter>
      <LanguageProvider>
        <TwitchTokenPill />
      </LanguageProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("ohne Token keine Anzeige", () => {
  useTwitchTokenStore.setState({
    status: "none",
    expiresAtMs: null,
    error: null,
  });
  renderPill();
  expect(screen.queryByTestId("twitch-token-pill")).toBeNull();
});

it("viel Restzeit: ruhige Anzeige", () => {
  useTwitchTokenStore.setState({
    status: "ok",
    expiresAtMs: NOW + (3 * 60 + 12) * 60_000,
    error: null,
    hasRefreshToken: true,
  });
  renderPill();
  const pill = screen.getByTestId("twitch-token-pill");
  expect(pill.getAttribute("data-tone")).toBe("ok");
  expect(pill.textContent).toMatch(/3.*12/);
});

it("letzte Stunde: Warnung", () => {
  useTwitchTokenStore.setState({
    status: "ok",
    expiresAtMs: NOW + 25 * 60_000,
    error: null,
  });
  renderPill();
  expect(
    screen.getByTestId("twitch-token-pill").getAttribute("data-tone"),
  ).toBe("warn");
});

it("Erneuerung gescheitert und knapp: Alarm mit Grund", () => {
  useTwitchTokenStore.setState({
    status: "error",
    expiresAtMs: NOW + 10 * 60_000,
    error: "HTTP 502",
  });
  renderPill();
  const pill = screen.getByTestId("twitch-token-pill");
  expect(pill.getAttribute("data-tone")).toBe("danger");
  expect(pill.getAttribute("title")).toMatch(/HTTP 502/);
});

it("abgelaufen: Alarm", () => {
  useTwitchTokenStore.setState({
    status: "ok",
    expiresAtMs: NOW - 1,
    error: null,
  });
  renderPill();
  expect(
    screen.getByTestId("twitch-token-pill").getAttribute("data-tone"),
  ).toBe("danger");
});
