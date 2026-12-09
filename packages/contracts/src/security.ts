/**
 * Sicherheits-Vertrag (§10).
 *
 * Referenz-Verfahren: Argon2id zur Passwort-/Schlüsselableitung (KEIN
 * Verschlüsselungsverfahren!) und AES-256-GCM für registrierte Secrets.
 * Die Verschlüsselung ist an die AKTIVIERTE App-Sicherheit gebunden —
 * ohne Aktivierung sind Eingaben nicht verschlüsselt.
 */

export interface SecurityStatus {
  enabled: boolean;
  /** Vault ist aktiviert, aber gesperrt (Master-Key nicht im Speicher). */
  locked: boolean;
  createdAt?: string;
}

/** Versioniertes Ciphertext-Bundle. Salt und Nonce werden mitgespeichert (§10). */
export interface EncryptedSecret {
  key: SecretKey;
  /** Base64. */
  ciphertext: string;
  /** Base64, 96-Bit-GCM-Nonce, zufällig je Verschlüsselung. */
  nonce: string;
  /** Base64, 16-Byte-Argon2id-Salt. */
  salt: string;
  /** Formatversion für zukünftige Migrationen. */
  version: number;
  updatedAt: string;
}

/**
 * Kanonische registrierte Secret-Key-Liste (§10: konsistent in Frontend,
 * Rust-Security und Backup übernehmen). Quelle der Wahrheit: DIESE Datei.
 * Rust spiegelt sie in src-tauri/src/security/registry.rs (Paritäts-Test).
 */
export const SECRET_KEYS = [
  "twitch.accessToken",
  "twitch.refreshToken",
  "twitch.clientSecret",
  "youtube.accessToken",
  "youtube.refreshToken",
  "youtube.apiKey",
  "obs.password",
  "tts.elevenlabs.apiKey",
  "tts.polly.accessKeyId",
  "tts.polly.secretAccessKey",
  "tts.piper.token",
  "discord.webhookUrl",
  "kofi.token",
  "cloud.bridgeToken",
  "cloud.sessionToken",
] as const;

export type SecretKey = (typeof SECRET_KEYS)[number];

export function isRegisteredSecretKey(key: string): key is SecretKey {
  return (SECRET_KEYS as readonly string[]).includes(key);
}

/**
 * Altbestand (§10): Alte TTS-Credentials können in einem Konfigurationsblob liegen.
 * Diese Pfade müssen von der Legacy-Migration erfasst und in registrierte Keys überführt werden.
 */
export const LEGACY_TTS_CREDENTIAL_PATHS = [
  "tts.providers.elevenlabs.apiKey",
  "tts.providers.polly.accessKeyId",
  "tts.providers.polly.secretAccessKey",
  "tts.providers.piper.token",
] as const;
