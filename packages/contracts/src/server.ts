/**
 * Server-Edition-Verträge (§17).
 *
 * Webanmeldung über serverseitig validierte Twitch-Identität. Eine Twitch-Moderatorrolle
 * ist NICHT automatisch eine Dashboard-Mitgliedschaft. Die Server-Anmeldung ist
 * Twitch-basiert — die Google-/YouTube-Anmeldung der Desktop-App ist nur die
 * YouTube-Integration und kein allgemeiner Web-Login (§11).
 */

export type DashboardRole = "owner" | "moderator" | "reader";

export interface Tenant {
  id: string;
  slug: string;
  displayName: string;
  createdAt: string;
}

export interface TenantMembership {
  id: string;
  tenantId: string;
  /** Twitch-User-ID der Mitgliedschaft. */
  twitchUserId: string;
  twitchDisplayName: string;
  role: DashboardRole;
  createdAt: string;
}

/**
 * Einladungen gelten für die vorgesehene Twitch-ID und sind zeitlich begrenzt
 * (§17: Pilotumfang, keine unbegrenzte SaaS-Freigabe).
 */
export interface Invite {
  id: string;
  tenantId: string;
  twitchUserId: string;
  role: DashboardRole;
  expiresAt: string;
  acceptedAt?: string;
  revokedAt?: string;
}

/**
 * Sessions: zufällige Tokens, gespeicherte SHA-256-Fingerprints,
 * Secure-/HttpOnly-/SameSite-Cookie. Sitzung und Sync-Bridge-Token sind
 * unterschiedliche Zugriffstypen (§17).
 */
export interface SessionInfo {
  id: string;
  createdAt: string;
  expiresAt: string;
  /** Nur für den Besitzer sichtbar, nie der Rohwert. */
  userAgent?: string;
}

/** Bot-Zustand pro Tenant (Server-Worker besitzt die Twitch-Chatverarbeitung, §17). */
export interface ServerBotState {
  tenantId: string;
  chatConnected: boolean;
  live: boolean;
  lastEventAt?: string;
  workerHeartbeatAt?: string;
}
