/**
 * Backup/Restore-Vertrag (§10, §20).
 *
 * Preserve/Replace-Politiken brauchen eigene Tests. Ciphertext darf nicht mit einem
 * unbekannten Schlüssel als normaler Klartext reimportiert werden.
 */

export type BackupPolicy = "preserve" | "replace";

export interface BackupOptions {
  /** Secrets nur einschließen, wenn sie mit einem eigenen Backup-Passwort NEU abgeleitet werden. */
  includeSecrets: boolean;
  /** Pflicht bei includeSecrets. */
  password?: string;
}

export interface BackupInfo {
  path: string;
  createdAt: string;
  /** SHA-256 über den Payload (Integrität, §20). */
  sha256: string;
  sizeBytes: number;
  /** App-Version zum Zeitpunkt des Backups. */
  version: string;
  includeSecrets?: boolean;
}

/**
 * Herkunftsbindung eines Backups (Befund 13.11.). Rust-Spiegel: `OriginStatus`
 * in `src-tauri/src/backup/container.rs` (Paritäts-Test dort).
 * - "verified": HMAC-SHA256 mit dem Installationsschlüssel gültig.
 * - "invalid": MAC vorhanden, aber fremder Schlüssel/ungültig → Restore bricht ab.
 * - "absent": Altbackup ohne MAC → eingeschränkt importierbar, Herkunft UNGEPRÜFT.
 * - "legacy": MAC mit dem abgelösten Schlüssel dieser Installation (er konnte in Sicherungen mitreisen) →
 *   eingeschränkt importierbar wie "absent".
 */
export type BackupOriginStatus = "verified" | "invalid" | "absent" | "legacy";

/**
 * Restore-Report mit drei Listen (§10: abgebrochenes Restore, fehlgeschlagene
 * Teilmigration und erneuter Versuch müssen prüfbar sein; Fehler dürfen weder
 * stillschweigend leeren noch eine scheinbar erfolgreiche inkonsistente Sitzung fortsetzen).
 *
 * `origin` (Befund 13.11.) sagt ehrlich, ob die Herkunft kryptografisch geprüft
 * wurde — ein Altbackup ohne Signatur bleibt importierbar, meldet aber "absent".
 */
export interface RestoreReport {
  restored: string[];
  skipped: string[];
  failed: string[];
  origin: BackupOriginStatus;
}

export interface BackupVerifyResult {
  ok: boolean;
  sha256: string;
  errors: string[];
  /** Herkunftsbindung (Befund 13.11.) — siehe {@link BackupOriginStatus}. */
  origin: BackupOriginStatus;
}
