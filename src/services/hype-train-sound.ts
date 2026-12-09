import { DEFAULT_AUDIO } from "@cactus/contracts";
import arrival from "../../src-tauri/assets/overlays/shared/hype-train-arrival.wav?url";
import departure from "../../src-tauri/assets/overlays/shared/hype-train-departure.wav?url";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useUiStore } from "@/stores/useUiStore";
import { applyLocalAudioOutput } from "./audio-output";

const cues = { arrival, departure };

export async function playHypeTrainSound(cue: keyof typeof cues): Promise<void> {
  const settings = useSettingsStore.getState().settings?.audio ?? DEFAULT_AUDIO;
  const enabled = () => useUiStore.getState().hypeTrainWidgetSoundEnabled;
  if (!enabled() || settings.previewVolume <= 0) return;

  try {
    const audio = new Audio(cues[cue]);
    audio.volume = 0.55 * Math.min(1, settings.previewVolume);
    await applyLocalAudioOutput(audio, settings.outputDeviceId);
    if (enabled()) await audio.play();
  } catch (error) {
    console.debug("[hype-train] Zuggeräusch konnte nicht abgespielt werden", error);
  }
}
