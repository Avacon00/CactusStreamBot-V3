/**
 * useUiStore (§4.4): Shell-Zustand für Sidebar, Streamer-Modus und Dashboard-Header.
 * Persistiert in localStorage (Fenster-Session-übergreifend, keine sensiblen Daten).
 */

import { create } from "zustand";

const STORAGE_KEY = "cactus.ui.v3";

interface PersistedUi {
  sidebarCollapsed: boolean;
  streamerMode: boolean;
  dashboardHeroOpen: boolean;
  obsStatusOpen: boolean;
  hypeTrainWidgetSoundEnabled: boolean;
  hypeTrainObsSoundEnabled: boolean | null;
}

const DEFAULT_UI: PersistedUi = {
  sidebarCollapsed: false,
  streamerMode: false,
  dashboardHeroOpen: true,
  obsStatusOpen: true,
  hypeTrainWidgetSoundEnabled: true,
  hypeTrainObsSoundEnabled: null,
};

function readPersisted(): PersistedUi {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_UI;
    const parsed = JSON.parse(raw) as Partial<PersistedUi>;
    return {
      sidebarCollapsed: parsed.sidebarCollapsed === true,
      streamerMode: parsed.streamerMode === true,
      dashboardHeroOpen: parsed.dashboardHeroOpen !== false,
      obsStatusOpen: parsed.obsStatusOpen !== false,
      hypeTrainWidgetSoundEnabled: parsed.hypeTrainWidgetSoundEnabled !== false,
      hypeTrainObsSoundEnabled: typeof parsed.hypeTrainObsSoundEnabled === "boolean" ? parsed.hypeTrainObsSoundEnabled : null,
    };
  } catch {
    // Defektes JSON → Defaults; kein Crash der Shell.
    return DEFAULT_UI;
  }
}

function persist(state: PersistedUi): void {
  const { sidebarCollapsed, streamerMode, dashboardHeroOpen, obsStatusOpen, hypeTrainWidgetSoundEnabled, hypeTrainObsSoundEnabled } = state;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      sidebarCollapsed, streamerMode, dashboardHeroOpen, obsStatusOpen, hypeTrainWidgetSoundEnabled, hypeTrainObsSoundEnabled,
    }));
  } catch {
    // localStorage kann voll/deaktiviert sein — UI bleibt funktionsfähig.
  }
}

export interface UiState extends PersistedUi {
  /** Von der Seitenleiste gesetzt: Konten-Einstellungen klappen diese Plattform direkt auf (nicht persistiert). */
  accountEditorRequest: "twitch" | "youtube" | null;
  requestAccountEditor: (platform: "twitch" | "youtube" | null) => void;
  toggleSidebar: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleStreamerMode: () => void;
  setStreamerMode: (on: boolean) => void;
  setDashboardHeroOpen: (open: boolean) => void;
  setObsStatusOpen: (open: boolean) => void;
  setHypeTrainWidgetSoundEnabled: (enabled: boolean) => void;
  setHypeTrainObsSoundEnabled: (enabled: boolean) => void;
}

export const useUiStore = create<UiState>((set, get) => ({
  ...readPersisted(),
  accountEditorRequest: null,
  requestAccountEditor: (platform) => set({ accountEditorRequest: platform }),

  toggleSidebar: () => get().setSidebarCollapsed(!get().sidebarCollapsed),
  setSidebarCollapsed: (collapsed) => {
    set({ sidebarCollapsed: collapsed });
    persist(get());
  },

  toggleStreamerMode: () => get().setStreamerMode(!get().streamerMode),
  setStreamerMode: (on) => {
    set({ streamerMode: on });
    persist(get());
  },

  setDashboardHeroOpen: (open) => {
    set({ dashboardHeroOpen: open });
    persist(get());
  },

  setObsStatusOpen: (open) => {
    set({ obsStatusOpen: open });
    persist(get());
  },

  setHypeTrainWidgetSoundEnabled: (enabled) => {
    set({ hypeTrainWidgetSoundEnabled: enabled });
    persist(get());
  },

  setHypeTrainObsSoundEnabled: (enabled) => {
    set({ hypeTrainObsSoundEnabled: enabled });
    persist(get());
  },
}));
