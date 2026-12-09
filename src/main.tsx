import { startDeckBridge } from "@/services/devices/deck";
import { startRemoteBridge } from "@/services/devices/remote";
import { isTauri } from "@tauri-apps/api/core";
/**
 * App-Bootstrap. Provider-Stapel gemäß CONVENTIONS:
 * LanguageProvider > ThemeProvider > TooltipProvider > App (+ sonner Toaster).
 *
 * Fonts: „Geist Variable"/„Geist Mono" sind als woff2 vendored
 * (src/assets/fonts/) und werden per @font-face in index.css geladen — das
 * geist-npm-Paket ist next/font-only und für Vite nicht nutzbar. Lokale
 * Dateien statt Paket-/Netz-Import: offline-fähig und CSP-freundlich.
 */

import React from "react";
import ReactDOM from "react-dom/client";
import { Toaster } from "sonner";

import "@/index.css";
import { App } from "@/App";
import { LanguageProvider } from "@/i18n";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RootErrorBoundary } from "@/components/root-error-boundary";
import { installGlobalErrorHandlers } from "@/services/diagnostics/client-errors";

installGlobalErrorHandlers();

if (isTauri()) void startDeckBridge().catch(error => console.error("Stream Deck bridge failed", error));
if (isTauri()) void startRemoteBridge().catch(error => console.error("Phone remote bridge failed", error));

const rootEl = document.getElementById("root");
if (!rootEl) {
  // Lauter Fehler statt weißem Bildschirm (§06: Fehler nicht verschleiern).
  throw new Error("Root-Element #root fehlt in index.html");
}

ReactDOM.createRoot(rootEl).render(
  <React.StrictMode>
    <RootErrorBoundary>
    <LanguageProvider>
      <ThemeProvider>
        <TooltipProvider delayDuration={200}>
          <App />
          <Toaster position="bottom-right" richColors closeButton />
        </TooltipProvider>
      </ThemeProvider>
    </LanguageProvider>
    </RootErrorBoundary>
  </React.StrictMode>,
);
