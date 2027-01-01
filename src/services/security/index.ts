/**
 * securityService (§10): App-Passwort, registrierte Secrets, Legacy-Migration.
 *
 * - Status-/Passwort-Funktionen sind 1:1 die IPC-Commands (security_*);
 *   Rust-Fehlermarken (wrong-password, rate-limited, password-too-short,
 *   security-not-enabled, security-already-enabled, unregistered-secret-key)
 *   bleiben UNVERÄNDERT in der Meldung — die UI mappt sie auf i18n, der
 *   Service erfindet keine eigenen Fehler.
 * - Secret-Keys werden VOR dem IPC gegen die Registry (SECRET_KEYS) geprüft —
 *   dieselbe Marke wie Rust, spart den Roundtrip bei Tippfehlern.
 * - Verschlüsselungs-Behauptung nur so wahr wie die aktivierte App-Sicherheit:
 *   deaktiviert = unverschlüsselt (v0), aktiviert+entsperrt = AES-256-GCM (v1).
 *   Rust ist ehrlich, die UI weist den Zustand aus (§10).
 * - Legacy-Migration ist TS-seitig: alte TTS-Credentials liegen laut Contract
 *   (LEGACY_TTS_CREDENTIAL_PATHS) „in einem Konfigurationsblob" — geprüft
 *   werden BEIDE möglichen Orte: eigenständige Settings-Zeilen mit dem
 *   Legacy-Key UND Pfade innerhalb des "tts.settings"-Blobs. Gelöscht wird
 *   erst, wenn ALLE Werte als registrierte Secrets gespeichert sind (§06);
 *   Fehler → nichts gelöscht, Wiederholung idempotent.
 */

import {
  isRegisteredSecretKey,
  LEGACY_TTS_CREDENTIAL_PATHS,
  type EncryptedSecret,
  type SecretKey,
  type SecurityStatus,
} from "@cactus/contracts";
import { getDb, settingsRepo } from "@/services/database";
import { ipc } from "@/services/ipc";

/** Settings-Key des TTS-Konfigurationsblobs (Legacy-Ort #2). */
const LEGACY_BLOB_KEY = "tts.settings";

interface LegacyHit {
  path: string;
  targetKey: SecretKey;
  value: string;
  /** true = Wert innerhalb des "tts.settings"-Blobs; false = eigene Settings-Zeile. */
  inBlob: boolean;
  /** Pfadsegmente innerhalb des Blobs (ohne die "tts."-Domäne). */
  blobSegments: string[];
}

/** DTO-Prüfung: camelCase aus Rust, createdAt fehlt bei deaktivierter Sicherheit. */
function toStatus(raw: unknown): SecurityStatus {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("security command returned no status object");
  }
  const value = raw as Record<string, unknown>;
  return {
    enabled: value.enabled === true,
    locked: value.locked === true,
    ...(typeof value.createdAt === "string" ? { createdAt: value.createdAt } : {}),
  };
}

const availableListeners = new Set<() => void>();

function notifyAvailable(raw: unknown): SecurityStatus {
  const status = toStatus(raw);
  if (!status.locked) {
    for (const listener of availableListeners) {
      try {
        listener();
      } catch (err) {
        console.warn("[security] vault availability listener failed", err);
      }
    }
  }
  return status;
}

function requireRegisteredKey(key: string): SecretKey {
  if (!isRegisteredSecretKey(key)) {
    // Dieselbe Marke wie Rust — UI/i18n können sich darauf verlassen.
    throw new Error(`unregistered-secret-key: ${key}`);
  }
  return key;
}

function readBlobPath(blob: unknown, segments: readonly string[]): unknown {
  let current: unknown = blob;
  for (const segment of segments) {
    if (typeof current !== "object" || current === null) return undefined;
    current = Object.getOwnPropertyDescriptor(current, segment)?.value;
  }
  return current;
}

function deleteBlobPath(blob: Record<string, unknown>, segments: readonly string[]): void {
  const last = segments.at(-1);
  if (last === undefined) return;
  let current: unknown = blob;
  for (const segment of segments.slice(0, -1)) {
    if (typeof current !== "object" || current === null) return;
    current = Object.getOwnPropertyDescriptor(current, segment)?.value;
  }
  if (typeof current === "object" && current !== null && Object.hasOwn(current, last)) {
    delete (current as Record<string, unknown>)[last];
  }
}

/** Legacy-Pfad → registrierter Secret-Key (Parität zur Contracts-Liste). */
function legacyTargetKey(path: string): SecretKey | null {
  switch (path) {
    case "tts.providers.elevenlabs.apiKey":
      return "tts.elevenlabs.apiKey";
    case "tts.providers.polly.accessKeyId":
      return "tts.polly.accessKeyId";
    case "tts.providers.polly.secretAccessKey":
      return "tts.polly.secretAccessKey";
    case "tts.providers.piper.token":
      return "tts.piper.token";
    default:
      return null;
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Findet Legacy-Credentials in Settings-Zeilen UND im TTS-Blob. */
function findLegacyHits(all: Record<string, unknown>): LegacyHit[] {
  const hits: LegacyHit[] = [];
  for (const path of LEGACY_TTS_CREDENTIAL_PATHS) {
    const targetKey = legacyTargetKey(path);
    if (!targetKey) continue; // defensiv: Contracts-Liste driftet
    const blobSegments = path.split(".").slice(1);
    // Ort 1: eigenständige Settings-Zeile (Altbestand ohne Registry-Zwang)
    const rowValue = all[path];
    if (isNonEmptyString(rowValue)) {
      hits.push({ path, targetKey, value: rowValue, inBlob: false, blobSegments });
    }
    // Ort 2: innerhalb des "tts.settings"-Blobs (Contract-Formulierung)
    const blobValue = readBlobPath(all[LEGACY_BLOB_KEY], blobSegments);
    if (isNonEmptyString(blobValue)) {
      hits.push({ path, targetKey, value: blobValue, inBlob: true, blobSegments });
    }
  }
  return hits;
}

export const securityService = {
  onAvailable(listener: () => void): () => void {
    availableListeners.add(listener);
    return () => availableListeners.delete(listener);
  },

  status(): Promise<SecurityStatus> {
    return ipc<unknown>("security_status").then(toStatus);
  },

  /** Aktiviert die App-Sicherheit; rüstet vorhandene v0-Secrets auf v1 hoch. */
  enable(password: string): Promise<SecurityStatus> {
    return ipc<unknown>("security_enable", { password }).then(notifyAvailable);
  },

  /** Deaktiviert mit Passwortprüfung; Secrets werden ehrlich auf v0 abgestuft. */
  disable(password: string): Promise<SecurityStatus> {
    return ipc<unknown>("security_disable", { password }).then(notifyAvailable);
  },

  unlock(password: string): Promise<SecurityStatus> {
    return ipc<unknown>("security_unlock", { password }).then(notifyAvailable);
  },

  lock(): Promise<SecurityStatus> {
    return ipc<unknown>("security_lock").then(toStatus);
  },

  /** Rust verschlüsselt alle Secrets transaktional neu; Fehler → Rollback. */
  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    await ipc<unknown>("security_change_password", { currentPassword, newPassword });
  },

  /**
   * Speichert ein Secret: v1 (AES-256-GCM) bei aktivierter App-Sicherheit,
   * sonst ehrlich unverschlüsselt (v0) — keine Scheinverschlüsselung (§10).
   */
  async encryptSecret(key: string, plaintext: string): Promise<EncryptedSecret> {
    requireRegisteredKey(key);
    if (plaintext === "") {
      throw new Error("secret value must not be empty");
    }
    return ipc<EncryptedSecret>("security_encrypt_secret", { key, plaintext });
  },

  /** Gespeicherter Secret-Wert; `null` = nicht gespeichert. Gesperrt → locked-Fehler. */
  async decryptSecret(key: string): Promise<string | null> {
    requireRegisteredKey(key);
    return ipc<string | null>("security_decrypt_secret", { key });
  },

  /** Registrierte Keys mit gespeichertem Wert (Rust filtert Unregistriertes). */
  async listStoredKeys(): Promise<string[]> {
    const keys = await ipc<unknown>("security_list_secret_keys");
    return Array.isArray(keys) ? keys.filter((k): k is string => typeof k === "string") : [];
  },

  /**
   * Legacy-Check (§10): welche alten TTS-Credentials liegen in den Settings?
   * Lesefehler werden geworfen — nie „keine gefunden" bei Fehler (§06).
   */
  async checkLegacySecrets(): Promise<string[]> {
    const all = await settingsRepo.getAll();
    const paths = findLegacyHits(all).map((hit) => hit.path);
    return [...new Set(paths)]; // Row + Blob desselben Pfads = EIN Fund
  },

  /**
   * Migration Legacy → registrierte Keys; gibt die Zahl der migrierten Werte
   * zurück. Reihenfolge: ALLES verschlüsseln, erst DANN legacy-Orte löschen.
   */
  async migrateLegacy(): Promise<number> {
    const all = await settingsRepo.getAll();
    const hits = findLegacyHits(all);
    if (hits.length === 0) return 0;

    for (const hit of hits) {
      await securityService.encryptSecret(hit.targetKey, hit.value);
    }

    // Blob-Funde: bereinigtes Objekt als Ganzes zurück schreiben.
    const blobHits = hits.filter((h) => h.inBlob);
    if (blobHits.length > 0) {
      const rawBlob = all[LEGACY_BLOB_KEY];
      if (typeof rawBlob === "object" && rawBlob !== null) {
        const cleaned = JSON.parse(JSON.stringify(rawBlob)) as Record<string, unknown>;
        for (const hit of blobHits) {
          deleteBlobPath(cleaned, hit.blobSegments);
        }
        await settingsRepo.setMany([[LEGACY_BLOB_KEY, cleaned]]);
      }
    }

    // Zeilen-Funde: Legacy-Keys sind UNregistriert — das Repo verweigert
    // dort das Schreiben, also direkter DELETE (Altbestand außerhalb der
    // Registry; der normale Schreibpfad bleibt registry-geschützt).
    const rowHits = hits.filter((h) => !h.inBlob);
    if (rowHits.length > 0) {
      const db = await getDb();
      for (const hit of rowHits) {
        await db.execute("DELETE FROM settings WHERE key = ?", [hit.path]);
      }
    }
    return hits.length;
  },
};
