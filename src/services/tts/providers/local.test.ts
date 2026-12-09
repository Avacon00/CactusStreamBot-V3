import { beforeEach, describe, expect, it, vi } from "vitest";

const { ipcMock } = vi.hoisted(() => ({
  ipcMock: vi.fn(),
}));

vi.mock("@/services/ipc", () => ({ ipc: ipcMock }));

import { listLocalVoices } from "./local";

beforeEach(() => {
  ipcMock.mockReset();
});

describe("listLocalVoices", () => {
  it("liefert geprüfte LocalTtsVoiceInfo-Einträge aus tts_list_voices", async () => {
    ipcMock.mockResolvedValueOnce([
      { id: "de", name: "German", language: "de", gender: "M", engine: "espeak-ng" },
      { id: "en-us", name: "English (America)", language: "en-us", engine: "espeak" },
    ]);

    const voices = await listLocalVoices();
    expect(ipcMock).toHaveBeenCalledWith("tts_list_voices");
    expect(voices).toEqual([
      { id: "de", name: "German", language: "de", gender: "M", engine: "espeak-ng" },
      { id: "en-us", name: "English (America)", language: "en-us", engine: "espeak" },
    ]);
  });

  it("lehnt ungültige DTOs ehrlich ab statt sie still zu übernehmen", async () => {
    ipcMock.mockResolvedValueOnce([
      { id: "de", name: "German", language: "de", engine: "unknown-engine" },
    ]);

    await expect(listLocalVoices()).rejects.toThrow(/unknown engine/i);
  });
});
