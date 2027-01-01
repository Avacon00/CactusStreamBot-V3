/**
 * obsClient (§14/§15): Singleton-Verbindung zu obs-websocket v5.
 *
 * Vertrag mit den Consumern (verifiziert):
 * - obs-section: `await obsClient.connect(host.trim(), Number(port) || 4455)`
 *   in try/catch → connect WIRFT bei Fehlschlag (Meldung landet im Toast).
 * - obs-section: `await obsClient.disconnect()` OHNE catch → wirft nie.
 * - „connected" wird ERST nach Identified gemeldet (obsWebSocket garantiert
 *   das); Zustände gehen an useConnectionStore.setObs (§11: getrennte,
 *   ehrliche Zustände).
 *
 * Passwort: securityService.decryptSecret("obs.password") — null = ohne Auth.
 * Das Passwort erscheint nie in Zustandsdetails/Fehlern (§10).
 *
 * Grenzen (dokumentiert, §08):
 * - OBS läuft lokal. localhost wird auf IPv4-Loopback vereinheitlicht.
 * - Kein Auto-Reconnect im Client: unerwarteter Close → Zustand
 *   „disconnected" mit Code; Neuversuch ist Aufgabe der UI/Hooks.
 * - Host/Port-Persistenz machen die Consumer (obs-section/SetupWizard
 *   schreiben obs.* via settingsRepo) — der Client verbindet nur.
 */

import type { ObsRequestType } from "@cactus/contracts";
import { toast } from "@/components/ui/toast";
import { runtimeStrings } from "@/hooks/runtime-strings";
import { securityService } from "@/services/security";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { ObsWebSocket } from "./obsWebSocket";

function obsEndpoint(host: string, port: number): URL {
  if (!["localhost", "127.0.0.1"].includes(host.trim().toLowerCase()) ||
      !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("invalid OBS WebSocket address");
  }
  // OBS WebSocket v5 uses plaintext only on the fixed local loopback interface.
  return new URL(`ws://127.0.0.1:${port}`);
}

let socket: ObsWebSocket | null = null;
let connectionGeneration = 0;

export const obsClient = {
  /** Prüft den OBS-Handshake in einer eigenen, kurzlebigen Verbindung. */
  async testConnection(host: string, port: number, inputPassword: string, signal: AbortSignal): Promise<void> {
    const endpoint = obsEndpoint(host, port);
    const password = inputPassword.trim() || await securityService.decryptSecret("obs.password");
    signal.throwIfAborted();
    const probe = new ObsWebSocket();
    const abort = (): void => probe.disconnect();
    signal.addEventListener("abort", abort, { once: true });
    try {
      await probe.connect(endpoint.href, password);
    } finally {
      signal.removeEventListener("abort", abort);
      probe.disconnect();
    }
  },

  /**
   * Verbindet zu lokalem OBS und identifiziert sich. Wirft bei jedem
   * Fehlschlag (Timeout, Auth, CSP-Block, OBS aus) mit ehrlicher Meldung und
   * setzt den Verbindungszustand entsprechend.
   */
  async connect(host: string, port: number): Promise<void> {
    const url = obsEndpoint(host, port);
    const generation = ++connectionGeneration;
    const endpoint = url.host;
    socket?.disconnect();
    socket = null;
    useConnectionStore.getState().setObs("checking", endpoint);
    try {
      const password = await securityService.decryptSecret("obs.password");
      if (generation !== connectionGeneration) throw new Error("OBS connection request replaced");
      const next = new ObsWebSocket();
      socket = next;
      next.onClose((code, reason) => {
        if (socket !== next) return; // veraltete Verbindung — ignorieren
        socket = null;
        useConnectionStore
          .getState()
          .setObs("disconnected", `OBS closed the connection (code ${code}${reason ? `: ${reason}` : ""})`);
      });
      await next.connect(url.href, password);
      if (generation !== connectionGeneration || socket !== next) {
        next.disconnect();
        throw new Error("OBS connection request replaced");
      }
      useConnectionStore.getState().setObs("connected", endpoint);
      // Replay-Puffer auf Wunsch starten (Einstellung obs.autoStartReplayBuffer). Dynamisch geladen,
      // weil replay-buffer.ts diesen Client importiert; ein Fehlschlag macht die Verbindung nicht kaputt.
      void import("./replay-buffer")
        .then((module) => module.autoStartReplayBufferIfEnabled())
        .catch((bufferErr: unknown) => {
          const reason = bufferErr instanceof Error ? bufferErr.message : String(bufferErr);
          console.warn("[obs] replay buffer auto-start failed:", reason);
          toast.warning(runtimeStrings().replayBufferStartFailed(reason));
        });
      void import("./reload-sources")
        .then((module) => module.reloadSourcesThatNeverLoaded())
        .then((names) => {
          if (names.length > 0) toast.info(runtimeStrings().obsSourcesReloaded(names));
        })
        .catch((reloadErr: unknown) => console.warn("[obs] reloading browser sources failed:", reloadErr));
    } catch (err) {
      if (generation === connectionGeneration) {
        socket = null;
        const message = err instanceof Error ? err.message : String(err);
        useConnectionStore.getState().setObs("error", message);
      }
      throw err; // Consumer (obs-section, SetupWizard) fangen und zeigen die Meldung
    }
  },

  /** Trennt sauber; wirft nie (obs-section ruft ohne catch auf). */
  async disconnect(): Promise<void> {
    ++connectionGeneration;
    const current = socket;
    socket = null;
    current?.disconnect();
    useConnectionStore.getState().setObs("disconnected", "stopped by user");
  },

  /**
   * Request an OBS (op 6/7). Wirft, wenn nicht verbunden oder wenn OBS
   * result=false meldet (inkl. code/comment aus requestStatus).
   */
  async request(type: ObsRequestType, data?: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (socket === null || !socket.isConnected()) {
      throw new Error("OBS is not connected — connect under Settings → OBS first");
    }
    return socket.request(type, data);
  },

  isConnected(): boolean {
    return socket !== null && socket.isConnected();
  },

  async listScenes(): Promise<{ currentProgramSceneName: string; scenes: string[] }> {
    const res = await obsClient.request("GetSceneList");
    const current =
      typeof res.currentProgramSceneName === "string" ? res.currentProgramSceneName : "";
    const rawScenes = Array.isArray(res.scenes) ? res.scenes : [];
    const scenes = rawScenes
      .map((s) => (typeof s === "object" && s !== null ? (s as Record<string, unknown>).sceneName : null))
      .filter((name): name is string => typeof name === "string" && name !== "");
    return { currentProgramSceneName: current, scenes };
  },

  async setCurrentScene(sceneName: string): Promise<void> {
    await obsClient.request("SetCurrentProgramScene", { sceneName });
  },

  async saveReplayBuffer(): Promise<void> {
    await obsClient.request("SaveReplayBuffer");
  },
};
