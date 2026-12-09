/** Läuft die Oberfläche unter Windows? Die WebView nennt das System in ihrer Kennung. */
export const isWindows = (): boolean => typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);
