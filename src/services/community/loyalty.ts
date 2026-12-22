/**
 * loyaltyService (§11/§16): Treuepunkte — Vergabe NUR über Twitch-Chat,
 * manuelle Korrekturen über die CommunityPage.
 * - Config lebt in registrierten Settings-Keys ("community.loyalty.enabled",
 *   "community.loyalty.pointsPerMessage", §10) — kein eigener Speicher.
 * - `saveConfig` liefert boolean und wirft NIE: die LoyaltyTab ruft sie ohne
 *   try/catch auf; ein Wurf wäre ein unbehandeltes Rejection (§06: Fehler
 *   sichtbar als Toast "Speichern fehlgeschlagen", Draft bleibt erhalten).
 * - `getConfig` DARF werfen (die Seite fängt und zeigt Load-Fehler ehrlich).
 * - Punktestand geht nie ins Minus (Repo wirft "insufficient points").
 */

import type { LoyaltyAccount, LoyaltyShopItem } from "@cactus/contracts";
import { soundsRepo } from "@/services/database/repositories/sounds";
import { soundboardService } from "@/services/soundboard";
import { loyaltyRepo } from "@/services/database";
import { settingsRepo } from "@/services/database/repositories/settings";

export interface LoyaltyConfig {
  enabled: boolean;
  pointsPerMessage: number;
}

export type RedeemOutcome =
  | { ok: true; item: LoyaltyShopItem; balance: number }
  | { ok: false; reason: "shop-disabled" | "not-found" }
  | { ok: false; reason: "insufficient"; cost: number }
  | { ok: false; reason: "unavailable" | "refunded" | "refund-failed"; title: string };

/** Standard: Loyalty aus (opt-in), 10 Punkte pro Chat-Nachricht. */
const DEFAULT_CONFIG: LoyaltyConfig = { enabled: false, pointsPerMessage: 10 };

const KEY_ENABLED = "community.loyalty.enabled";
const KEY_POINTS = "community.loyalty.pointsPerMessage";
const KEY_SHOP_ENABLED = "community.loyalty.shopEnabled";
const KEY_SHOP = "community.loyalty.shop";

function normalizeShopItem(raw: unknown): LoyaltyShopItem | null {
  if (typeof raw !== "object" || raw === null) return null;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === "string" && item.id.trim() !== "" ? item.id.trim() : "";
  const code = typeof item.code === "string" ? item.code.trim().replace(/^!+/, "").toLowerCase() : "";
  const title = typeof item.title === "string" ? item.title.trim() : "";
  const cost = typeof item.cost === "number" && Number.isFinite(item.cost) ? Math.trunc(item.cost) : NaN;
  const enabled = item.enabled !== false;
  const soundId = typeof item.soundId === "string" ? item.soundId.trim() : "";
  if (id === "" || code === "" || title === "" || !Number.isFinite(cost) || cost <= 0) {
    return null;
  }
  const normalized: LoyaltyShopItem = { id, code, title, cost, enabled };
  if (soundId) normalized.soundId = soundId;
  return normalized;
}

export const loyaltyService = {
  async getConfig(): Promise<LoyaltyConfig> {
    const all = await settingsRepo.getAll();
    const enabled = typeof all[KEY_ENABLED] === "boolean" ? (all[KEY_ENABLED] as boolean) : DEFAULT_CONFIG.enabled;
    const raw = all[KEY_POINTS];
    const pointsPerMessage =
      typeof raw === "number" && Number.isFinite(raw) && raw >= 0
        ? Math.trunc(raw)
        : DEFAULT_CONFIG.pointsPerMessage;
    return { enabled, pointsPerMessage };
  },

  /** Persistiert die Config; false bei ungültigen Werten oder Schreibfehler. */
  async saveConfig(config: LoyaltyConfig): Promise<boolean> {
    try {
      const enabled = config?.enabled === true;
      const pointsPerMessage = config?.pointsPerMessage;
      if (typeof pointsPerMessage !== "number" || !Number.isFinite(pointsPerMessage) || pointsPerMessage < 0) {
        return false;
      }
      await settingsRepo.setMany([
        [KEY_ENABLED, enabled],
        [KEY_POINTS, Math.trunc(pointsPerMessage)],
      ]);
      return true;
    } catch {
      return false;
    }
  },

  async listAccounts(): Promise<LoyaltyAccount[]> {
    return loyaltyRepo.listAccounts();
  },

  /** Manuelle Korrektur (CommunityPage) — Zielkonto existiert immer. */
  async adjust(userId: string, delta: number, reason: string): Promise<LoyaltyAccount> {
    return loyaltyRepo.adjust(userId, delta, reason);
  },

  /**
   * Chat-Pfad: Punkte pro Nachricht (nur bei aktiver Config).
   * null = ehrlich "nicht aktiv"/kein Konto angelegt — keine Phantomvergabe.
   */
  async grantChatPoints(userId: string, displayName: string): Promise<LoyaltyAccount | null> {
    const config = await this.getConfig();
    if (!config.enabled || config.pointsPerMessage <= 0) {
      return null;
    }
    return loyaltyRepo.adjust(userId, config.pointsPerMessage, "chat-message", displayName);
  },

  async getShop(): Promise<{ enabled: boolean; items: LoyaltyShopItem[] }> {
    const all = await settingsRepo.getAll();
    const enabled = all[KEY_SHOP_ENABLED] !== false;
    const raw = all[KEY_SHOP];
    const items = Array.isArray(raw) ? raw.map(normalizeShopItem).filter((item) => item !== null) : [];
    return { enabled, items };
  },

  async listShopItems(): Promise<LoyaltyShopItem[]> {
    return (await this.getShop()).items;
  },

  async saveShopEnabled(enabled: boolean): Promise<boolean> {
    try {
      await settingsRepo.setMany([[KEY_SHOP_ENABLED, enabled]]);
      return true;
    } catch {
      return false;
    }
  },

  async saveShopItems(items: readonly LoyaltyShopItem[]): Promise<boolean> {
    try {
      const normalized: LoyaltyShopItem[] = [];
      for (const entry of items) {
        const parsed = normalizeShopItem(entry);
        if (parsed === null) return false;
        normalized.push(parsed);
      }
      await settingsRepo.setMany([[KEY_SHOP, normalized as unknown as Record<string, unknown>[]] ]);
      return true;
    } catch {
      return false;
    }
  },

  async redeemShopItem(userId: string, displayName: string, rawCode: string): Promise<RedeemOutcome> {
    const needle = rawCode.trim().replace(/^!+/, "").toLowerCase();
    const { enabled, items } = await this.getShop();
    if (!enabled) return { ok: false, reason: "shop-disabled" };
    const item = items.find((candidate) => candidate.enabled && candidate.code === needle);
    if (!item) return { ok: false, reason: "not-found" };
    const account = await loyaltyRepo.getAccount(userId);
    if (!account || account.points < item.cost) {
      return { ok: false, reason: "insufficient", cost: item.cost };
    }
    const sound = item.soundId ? await soundsRepo.get(item.soundId) : null;
    if (item.soundId && (!sound?.enabled || !(await soundboardService.pathExists(sound.path)))) {
      return { ok: false, reason: "unavailable", title: item.title };
    }
    const debitId = crypto.randomUUID();
    let updated: LoyaltyAccount;
    try {
      updated = await loyaltyRepo.adjust(userId, -item.cost, `redeem:${item.code}`, displayName, { ledgerId: debitId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("insufficient points")) {
        return { ok: false, reason: "insufficient", cost: item.cost };
      }
      throw err;
    }

    if (sound) {
      let started = false;
      try {
        await soundboardService.play(sound, () => { started = true; }, { allowLocalFallback: false });
        if (!started) throw new Error("Sound stopped before playback");
      } catch (error) {
        console.warn("[loyalty] reward playback failed", error);
        try {
          await loyaltyRepo.refundShopSound(userId, debitId, item.cost);
          return { ok: false, reason: "refunded", title: item.title };
        } catch (refundError) {
          console.error("[loyalty] verify refund for debit", debitId, refundError);
          return { ok: false, reason: "refund-failed", title: item.title };
        }
      }
    }
    return { ok: true, item, balance: updated.points };
  },
};
