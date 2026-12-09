// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_ESCALATION } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { service } = vi.hoisted(() => ({
  service: {
    loadEscalation: vi.fn(),
    saveEscalation: vi.fn(),
    loadLinkPermitSeconds: vi.fn(),
    saveLinkPermitSeconds: vi.fn(),
  },
}));
vi.mock("@/services/moderation", () => ({ moderationService: service }));

import { EscalationCard } from "./escalation-card";

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  vi.resetAllMocks();
  service.loadEscalation.mockResolvedValue({ ...DEFAULT_ESCALATION });
  service.loadLinkPermitSeconds.mockResolvedValue(60);
  service.saveEscalation.mockResolvedValue(true);
  service.saveLinkPermitSeconds.mockResolvedValue(true);
});
afterEach(cleanup);

function show() {
  return render(
    <LanguageProvider>
      <EscalationCard />
    </LanguageProvider>,
  );
}

it("zeigt die Stufen, ist anfangs ungeändert und speichert erst nach einer Änderung", async () => {
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: /Eskalation/ })); // Karte aufklappen
  const save = await screen.findByRole("button", { name: "Eskalation speichern" });
  expect(save).toBeDisabled();
  expect(screen.getAllByRole("listitem")).toHaveLength(DEFAULT_ESCALATION.steps.length);

  await user.click(screen.getByRole("switch", { name: "Eskalationsleiter verwenden" }));
  expect(save).toBeEnabled();
  await user.click(save);
  await waitFor(() => expect(service.saveEscalation).toHaveBeenCalledTimes(1));
  expect(service.saveEscalation.mock.calls[0]?.[0]).toMatchObject({ enabled: true });
});

it("klemmt die !permit-Dauer beim Verlassen des Felds und speichert sie", async () => {
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: /Eskalation/ }));
  const field = await screen.findByLabelText("!permit: Links erlaubt für (Sekunden)");
  await user.clear(field);
  await user.type(field, "99999");
  await user.tab();
  expect(service.saveLinkPermitSeconds).toHaveBeenCalledWith(3600);
  expect(field).toHaveValue(3600);
});
