/**
 * Systemauslastung des Rechners (Redesign v3): CPU, RAM, GPU und der Datenträger,
 * auf dem OBS aufnimmt. Werte kommen vom Rust-Command `system_stats`; was die
 * Plattform nicht liefert (z. B. GPU ohne AMD-sysfs oder nvidia-smi), ist `null`.
 */

import { ipc } from "@/services/ipc";

export interface SystemStats {
  cpuName?: string | null;
  cpuPercent: number;
  memoryUsedBytes: number;
  memoryTotalBytes: number;
  gpu: { name?: string | null; percent: number; vramUsedBytes: number | null; vramTotalBytes: number | null } | null;
  disk: { mountPoint: string; kind: string | null; totalBytes: number; freeBytes: number } | null;
}

export const systemStatsService = {
  /** `diskPath`: Aufnahmeordner von OBS; ohne Pfad bleibt `disk` null. */
  read(diskPath: string | null): Promise<SystemStats> {
    return ipc<SystemStats>("system_stats", { diskPath });
  },
};
