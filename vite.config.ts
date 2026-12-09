import path from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type UserConfig } from "vite";

const root = import.meta.dirname;

// Tauri expects a fixed dev port and should not clear the terminal.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(root, "src"),
      "@cactus/contracts": path.resolve(root, "packages/contracts/src/index.ts"),
      "@cactus/core": path.resolve(root, "packages/core/src/index.ts"),
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: "es2022",
    outDir: "dist",
    sourcemap: true,
  },
  // Vitest-Pickup EXPLIZIT festschreiben (Audit-Befund 11.11.): der Default-
  // Include erfasst packages/** nur zufällig — wer ihn je verengt, würde die
  // core-/contracts-Tests still verlieren.
  // Cast statt "/// <reference types="vitest/config" />": Vitest 3 augmentiert
  // sein EIGENES verschachteltes vite, nicht Vite 8. defineConfig gibt das
  // Objekt unverändert zurück, test.include bleibt zur Laufzeit erhalten.
  test: {
    include: ["src/**/*.test.{ts,tsx}", "packages/*/src/**/*.test.{ts,tsx}", "scripts/**/*.test.mjs"],
  },
} as UserConfig & { test: { include: string[] } });
