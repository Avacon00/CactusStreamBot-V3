const STORAGE_KEY = "cactus.twitch.viewer-history.v3";
const MAX_SAMPLES = 480;
// Allow normal response-time jitter around the 15s poll, while suppressing
// closely spaced refreshes across reconnects and app restarts.
const MIN_SAMPLE_SPACING_MS = 7_500;

export const VIEWER_HISTORY_WINDOW_MS = 60 * 60_000;

export interface ViewerSample {
  streamId: string;
  observedAtMs: number;
  viewerCount: number;
}

export function isViewerCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isSample(value: unknown): value is ViewerSample {
  if (typeof value !== "object" || value === null) return false;
  const sample = value as Partial<ViewerSample>;
  return typeof sample.streamId === "string" && sample.streamId.trim().length > 0 &&
    sample.streamId.length <= 128 &&
    typeof sample.observedAtMs === "number" && Number.isSafeInteger(sample.observedAtMs) &&
    sample.observedAtMs > 0 && isViewerCount(sample.viewerCount);
}

function readHistory(): ViewerSample[] | null {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw === null) return [];
  let samples: unknown;
  try {
    samples = JSON.parse(raw);
  } catch {
    return null;
  }
  return Array.isArray(samples) && samples.length <= MAX_SAMPLES && samples.every(isSample)
    ? samples
    : null;
}

function withinWindow(samples: ViewerSample[], nowMs: number): ViewerSample[] {
  return samples.filter((sample) =>
    sample.observedAtMs >= nowMs - VIEWER_HISTORY_WINDOW_MS && sample.observedAtMs <= nowMs,
  );
}

export const viewerHistoryRepo = {
  list(streamId: string, nowMs: number): ViewerSample[] {
    const samples = readHistory();
    if (samples === null) throw new Error("Invalid Twitch viewer history");
    return withinWindow(samples, nowMs).filter((sample) => sample.streamId === streamId);
  },

  record(sample: ViewerSample): ViewerSample[] {
    if (!isSample(sample)) throw new Error("Invalid Twitch viewer sample");
    // A fresh confirmed sample can replace unreadable JSON. Storage access
    // errors still propagate so the caller can report a failed read or write.
    const retained = withinWindow(readHistory() ?? [], sample.observedAtMs);
    const streamSamples = retained.filter((point) => point.streamId === sample.streamId);
    const previous = streamSamples.at(-1);
    if (previous && sample.observedAtMs - previous.observedAtMs < MIN_SAMPLE_SPACING_MS) {
      return streamSamples;
    }

    // The desktop app has one main webview. This synchronous read/replace
    // publishes the new sample and evicts expired samples in one storage write.
    const updated = [...retained, sample].slice(-MAX_SAMPLES);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    return updated.filter((point) => point.streamId === sample.streamId);
  },
};
