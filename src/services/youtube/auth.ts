/** Google Desktop OAuth for read-only live chat. */
import type { SettingsValue } from "@cactus/contracts";
import { getDb, settingsRepo } from "@/services/database";
import { ipc } from "@/services/ipc";
import { securityService } from "@/services/security";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
let sessionRevision = 0;
let pendingMutation: Promise<unknown> = Promise.resolve();

function mutateCredentials(operation: () => Promise<void>): Promise<void> {
  const result = pendingMutation.then(operation);
  pendingMutation = result.catch(() => undefined);
  return result;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

interface GoogleTokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
}

export const youtubeAuth = {
  async authorize(clientId: string, signal: AbortSignal, channelId?: string): Promise<void> {
    const trimmed = clientId.trim();
    if (trimmed === "") throw new Error("YouTube client ID is empty");
    signal.throwIfAborted();
    const revision = ++sessionRevision;
    const requestId = crypto.randomUUID();
    const cancel = (): void => {
      void ipc<void>("youtube_cancel_authorization", { requestId }).catch(() => undefined);
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const tokens = await ipc<GoogleTokenResponse>("youtube_authorize", { requestId, clientId: trimmed });
      signal.throwIfAborted();
      const accessToken = str(tokens.access_token);
      if (!accessToken) throw new Error("Google returned no access token");
      await mutateCredentials(async () => {
        signal.throwIfAborted();
        if (revision !== sessionRevision) throw new Error("YouTube authorization changed");
        await securityService.encryptSecret("youtube.accessToken", accessToken);
        const refreshToken = str(tokens.refresh_token);
        if (refreshToken) await securityService.encryptSecret("youtube.refreshToken", refreshToken);
        else {
          const db = await getDb();
          await db.execute("DELETE FROM secret_meta WHERE key = 'youtube.refreshToken'");
        }
        const settings: Array<[string, SettingsValue]> = [["youtube.clientId", trimmed], ["youtube.enabled", true]];
        if (channelId !== undefined) settings.push(["youtube.channelId", channelId.trim()]);
        await settingsRepo.setMany(settings);
      });
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  },

  async disconnect(): Promise<void> {
    ++sessionRevision;
    await mutateCredentials(async () => {
      const db = await getDb();
      await db.execute("DELETE FROM secret_meta WHERE key IN (?, ?)", ["youtube.accessToken", "youtube.refreshToken"]);
      await settingsRepo.setMany([["youtube.enabled", false]]);
    });
  },

  async getValidAccessToken(): Promise<string | null> {
    await pendingMutation;
    const token = await securityService.decryptSecret("youtube.accessToken");
    return token !== null && token.trim() !== "" ? token : null;
  },

  /** Refresh-Grant; wirft ehrlich, wenn kein Refresh-Token vorhanden ist. */
  async refreshAccessToken(): Promise<string> {
    const revision = sessionRevision;
    const all = await settingsRepo.getAll();
    const clientId = typeof all["youtube.clientId"] === "string" ? (all["youtube.clientId"] as string) : "";
    if (clientId === "") throw new Error("YouTube client ID is not configured");
    const refreshToken = await securityService.decryptSecret("youtube.refreshToken");
    if (refreshToken === null || refreshToken === "") {
      throw new Error("no YouTube refresh token stored — re-authenticate (Settings → Accounts)");
    }
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
    });
    const body = (await res.json().catch(() => ({}))) as GoogleTokenResponse;
    if (!res.ok || str(body.access_token) === "") {
      throw new Error(
        `YouTube token refresh failed (HTTP ${res.status}) — re-authenticate (Settings → Accounts)`,
      );
    }
    const accessToken = str(body.access_token);
    await mutateCredentials(async () => {
      if (revision !== sessionRevision) throw new Error("YouTube authorization changed");
      await securityService.encryptSecret("youtube.accessToken", accessToken);
    });
    return accessToken;
  },
};
