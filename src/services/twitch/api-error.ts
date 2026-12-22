/** Fehlerantwort von Twitch Helix; `message` bleibt der maschinenlesbare Rohtext, `helixMessage` der Twitch-Text. */

function describeFailure(status: number, bodyText: string): string {
  return `Twitch API ${status}: ${bodyText.slice(0, 200)}`;
}

export class TwitchApiError extends Error {
  readonly status: number;
  readonly helixMessage: string;
  constructor(status: number, bodyText: string, readonly rateLimitResetMs?: number) {
    super(describeFailure(status, bodyText));
    this.name = "TwitchApiError";
    this.status = status;
    let helix = "";
    try {
      const parsed = JSON.parse(bodyText) as { message?: unknown };
      if (typeof parsed.message === "string") helix = parsed.message;
    } catch {
      // kein JSON-Körper: Rohtext bleibt in `message`
    }
    this.helixMessage = helix;
  }
}
