import { toast } from "@/components/ui/toast";
import { detectAppLang } from "@/i18n/app-language";
import de from "@/languages/de.json";
import en from "@/languages/en.json";

const warnedDevices = new Set<string>();

/** Apply the chosen device before playback. Explain a fallback once per device. */
export async function applyLocalAudioOutput(
  target: HTMLMediaElement | AudioContext,
  deviceId?: string,
): Promise<void> {
  if (!deviceId) return;
  const output = target as typeof target & { setSinkId?: (id: string) => Promise<void> };
  try {
    if (output.setSinkId) {
      await output.setSinkId(deviceId);
      warnedDevices.delete(deviceId);
      return;
    }
  } catch {
    // The WebView keeps its current output if switching fails.
  }
  if (warnedDevices.has(deviceId)) return;
  warnedDevices.add(deviceId);
  const strings = detectAppLang() === "de" ? de : en;
  toast.warning(strings.settings.audio.outputDeviceFallback);
}
