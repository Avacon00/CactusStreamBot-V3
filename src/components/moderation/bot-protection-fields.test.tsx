// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BotProtectionConfig } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { BotProtectionFields } from "./bot-protection-fields";

const legacy: BotProtectionConfig = {
  enabled: true,
  minUniqueUsers: 4,
  windowSeconds: 15,
  action: "timeout",
  timeoutSeconds: 600,
};

function Form({ onChange, disabled }: { onChange: (cfg: BotProtectionConfig) => void; disabled?: boolean }) {
  const [config, setConfig] = useState(legacy);
  return (
    <LanguageProvider>
      <BotProtectionFields config={config} disabled={disabled} onChange={(next) => {
        setConfig(next);
        onChange(next);
      }} />
    </LanguageProvider>
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "en");
});
afterEach(() => {
  cleanup();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("BotProtectionFields", () => {
  it("renders legacy values and changes only the edited criteria", () => {
    const changes: BotProtectionConfig[] = [];
    render(<Form onChange={(cfg) => changes.push(cfg)} />);
    const age = screen.getByRole("spinbutton", { name: "Account age window (days)" });
    const similarity = screen.getByRole("slider", { name: "Text similarity" });
    expect(age).toHaveValue(null);
    expect(similarity).toHaveValue("100");

    fireEvent.change(age, { target: { value: "7" } });
    fireEvent.change(similarity, { target: { value: "85" } });
    expect(changes).toEqual([
      { ...legacy, maxAccountAgeDays: 7 },
      { ...legacy, maxAccountAgeDays: 7, minTextSimilarityPercent: 85 },
    ]);

    fireEvent.change(age, { target: { value: "" } });
    expect(changes.at(-1)).toEqual({ ...legacy, minTextSimilarityPercent: 85 });
  });

  it("disables every input and the action selector when disabled", () => {
    render(<Form disabled onChange={() => {}} />);
    for (const field of screen.getAllByRole("spinbutton")) expect(field).toBeDisabled();
    expect(screen.getByRole("slider")).toBeDisabled();
    expect(screen.getByRole("combobox")).toBeDisabled();
  });
});
