/**
 * useLiveStreamStore (§4.4 / §15 / §16): Zentrale Live-Stream-Telemetrie.
 *
 * Eine einzige Wahrheitsquelle für Live-Status, Viewerzahl, Startzeit, Titel
 * und Kategorie — gespeist aus EventSub (stream.online/offline) sowie einem
 * gemeinsamen 15s-Helix-Polling (nur bei verbundener Twitch-API).
 * Dashboard-Cockpit, Commands (`stream-state`) und Overlay-Publisher (`pub:stream-info`)
 * lesen denselben Store, damit Helix nicht doppelt abgefragt wird.
 */

import { create } from "zustand";
import {
  isViewerCount,
  viewerHistoryRepo,
  type ViewerSample,
} from "@/services/database/repositories/viewer-history";
import { statsRepo } from "@/services/database/repositories/stats";
import { reportStorageFailure } from "@/services/database/storage-health";
import { twitchApi } from "@/services/twitch/api";
import { useConnectionStore } from "./useConnectionStore";

export const STREAM_POLL_INTERVAL_MS = 15_000;
const MAX_STREAM_REFRESH_AGE_MS = 2 * STREAM_POLL_INTERVAL_MS;

export interface StreamInfoPayload {
  live: boolean;
  streamId?: string;
  startedAtMs: number | null;
  title: string;
  gameName: string;
  viewerCount: number | null;
}

export interface LiveStreamState {
  live: boolean;
  startedAtMs: number | null;
  viewerCount: number | null;
  viewerObservedAtMs: number | null;
  viewerHistory: ViewerSample[];
  viewerHistoryError: boolean;
  title: string;
  gameName: string;
  lastUpdatedMs: number | null;
  loading: boolean;
  error: string | null;
  polling: boolean;

  setStreamStatus: (isLive: boolean, startedAtMs?: number | null) => void;
  applyStreamInfo: (info: StreamInfoPayload) => void;
  setChannelMeta: (meta: { title: string; gameName: string }) => void;
  reset: () => void;
  refresh: () => Promise<StreamInfoPayload | null>;
  startPolling: () => void;
  stopPolling: () => void;
}

let inFlightRefresh: Promise<StreamInfoPayload | null> | null = null;
let refreshGeneration = 0;
let pollStarted = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let unsubConnection: (() => void) | null = null;

const emptyViewers = {
  viewerCount: null,
  viewerObservedAtMs: null,
  viewerHistory: [] as ViewerSample[],
  viewerHistoryError: false,
};

const initialTelemetry = {
  ...emptyViewers,
  live: false,
  startedAtMs: null,
  title: "",
  gameName: "",
  lastUpdatedMs: null,
  loading: false,
  error: null,
};

function invalidateRefresh(): void {
  refreshGeneration += 1;
  inFlightRefresh = null;
}

function streamTelemetry(info: StreamInfoPayload, observedAtMs: number) {
  const viewerCount = info.live && isViewerCount(info.viewerCount) ? info.viewerCount : null;
  return {
    live: info.live,
    startedAtMs: info.live ? info.startedAtMs : null,
    viewerCount,
    viewerObservedAtMs: viewerCount === null ? null : observedAtMs,
    lastUpdatedMs: observedAtMs,
    error: null,
  };
}

export const useLiveStreamStore = create<LiveStreamState>((set, get) => ({
  ...initialTelemetry,
  polling: false,

  setStreamStatus(isLive, startedAtMs) {
    const state = get();
    const streamChanged = !isLive || !state.live ||
      (startedAtMs != null && startedAtMs !== state.startedAtMs);
    if (streamChanged) invalidateRefresh();
    set({
      ...(streamChanged ? { ...emptyViewers, loading: false } : {}),
      live: isLive,
      startedAtMs: isLive ? (startedAtMs ?? state.startedAtMs) : null,
      lastUpdatedMs: Date.now(),
      error: null,
    });
  },

  applyStreamInfo(info) {
    set((s) => ({
      ...emptyViewers,
      ...streamTelemetry(info, Date.now()),
      title: info.live ? info.title : s.title,
      gameName: info.live ? info.gameName : s.gameName,
    }));
  },

  setChannelMeta(meta) {
    set({
      title: meta.title,
      gameName: meta.gameName,
      lastUpdatedMs: Date.now(),
    });
  },

  reset() {
    invalidateRefresh();
    set(initialTelemetry);
  },

  async refresh() {
    if (pollStarted && useConnectionStore.getState().twitch.api.state !== "connected") return null;
    if (inFlightRefresh !== null) return inFlightRefresh;

    const generation = refreshGeneration;
    const requestedAtMs = Date.now();
    const isCurrent = () => generation === refreshGeneration;
    const request = (async (): Promise<StreamInfoPayload | null> => {
      set({ loading: true, error: null });
      try {
        const info = await twitchApi.getStreamInfo();
        if (!isCurrent()) return null;
        const observedAtMs = Date.now();
        const ageMs = observedAtMs - requestedAtMs;
        if (ageMs < 0 || ageMs > MAX_STREAM_REFRESH_AGE_MS) {
          throw new Error("Twitch stream telemetry request expired");
        }
        const telemetry = streamTelemetry(info, observedAtMs);

        if (info.live) {
          let viewerHistory = emptyViewers.viewerHistory;
          let viewerHistoryError = false;
          if (info.streamId && useConnectionStore.getState().twitch.api.state === "connected") {
            const streamId = info.streamId;
            try {
              viewerHistory = telemetry.viewerCount === null
                ? viewerHistoryRepo.list(streamId, observedAtMs)
                : viewerHistoryRepo.record({ streamId, observedAtMs, viewerCount: telemetry.viewerCount });
            } catch {
              viewerHistory = get().viewerHistory.filter((sample) => sample.streamId === streamId);
              viewerHistoryError = true;
            }
          }
          set({
            ...telemetry,
            title: info.title,
            gameName: info.gameName,
            loading: false,
            viewerHistory,
            viewerHistoryError,
          });
          // Für die Statistik: höchstens eine Stichprobe je Minute, nur bei laufender Sitzung (prüft das Repository).
          // Ein Schreibfehler macht den Poll nicht kaputt, wird aber sichtbar gemeldet.
          if (telemetry.viewerCount !== null) {
            void statsRepo
              .recordViewerSample(telemetry.viewerCount, observedAtMs)
              .catch((err: unknown) => reportStorageFailure("viewer_samples.insert", err));
          }
          return info;
        }

        // Publish the offline observation before the optional channel metadata fetch.
        set({ ...emptyViewers, ...telemetry, loading: false });
        if (typeof twitchApi.getChannelInfo === "function") {
          try {
            const channel = await twitchApi.getChannelInfo();
            if (isCurrent()) get().setChannelMeta(channel);
          } catch {
            // Keep the last known title and category.
          }
        }
        return isCurrent() ? info : null;
      } catch (err) {
        if (!isCurrent()) return null;
        set({
          viewerCount: null,
          viewerObservedAtMs: null,
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        });
        return null;
      }
    })();

    inFlightRefresh = request;
    try {
      return await request;
    } finally {
      if (inFlightRefresh === request) inFlightRefresh = null;
    }
  },

  startPolling() {
    if (pollStarted) return;
    pollStarted = true;
    set({ polling: true });

    let lastApiState = useConnectionStore.getState().twitch.api.state;
    if (lastApiState === "connected") {
      void get().refresh();
    }

    unsubConnection = useConnectionStore.subscribe((state) => {
      const apiState = state.twitch.api.state;
      if (apiState === lastApiState) return;
      lastApiState = apiState;
      if (apiState === "connected") {
        void get().refresh();
      } else if (apiState === "not-configured" || apiState === "disconnected") {
        get().reset();
      } else {
        invalidateRefresh();
        set({ ...emptyViewers, loading: false });
      }
    });

    pollTimer = setInterval(() => {
      if (useConnectionStore.getState().twitch.api.state !== "connected") return;
      void get().refresh();
    }, STREAM_POLL_INTERVAL_MS);
  },

  stopPolling() {
    if (!pollStarted) return;
    pollStarted = false;
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (unsubConnection !== null) {
      unsubConnection();
      unsubConnection = null;
    }
    invalidateRefresh();
    set({ ...initialTelemetry, polling: false });
  },
}));
