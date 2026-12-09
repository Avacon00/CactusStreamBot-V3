import * as React from "react";
import { reportClientError } from "@/services/diagnostics/client-errors";

interface State {
  error: Error | null;
}

/**
 * Letzte Auffanglinie um die ganze App. Sie hängt bewusst an keinem Provider (Sprache, Theme): Sind
 * genau die kaputt, bleibt sonst ein weißer Bildschirm. Texte deshalb direkt zweisprachig.
 */
export class RootErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    reportClientError("root-boundary", `${error.message}\n${error.stack ?? ""}\n${info.componentStack ?? ""}`);
  }

  render(): React.ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    const german = typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("de");
    return (
      <div
        role="alert"
        style={{
          minHeight: "100vh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          padding: 24,
          textAlign: "center",
          fontFamily: "system-ui, sans-serif",
          background: "#111",
          color: "#eee",
        }}
      >
        <h1 style={{ fontSize: 20, margin: 0 }}>
          {german ? "Die Oberfläche ist abgestürzt" : "The interface crashed"}
        </h1>
        <p style={{ maxWidth: 520, margin: 0, opacity: 0.8, wordBreak: "break-word" }}>{error.message}</p>
        <p style={{ maxWidth: 520, margin: 0, opacity: 0.6, fontSize: 13 }}>
          {german
            ? "Bot, Overlays und Verbindungen im Hintergrund laufen weiter. Neu laden stellt die Oberfläche wieder her."
            : "The bot, overlays and connections keep running in the background. Reloading restores the interface."}
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          style={{ padding: "8px 16px", borderRadius: 6, border: "1px solid #555", background: "#222", color: "#eee", cursor: "pointer" }}
        >
          {german ? "Neu laden" : "Reload"}
        </button>
      </div>
    );
  }
}
