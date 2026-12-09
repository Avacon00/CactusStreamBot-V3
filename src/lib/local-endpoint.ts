/**
 * Welche selbst betriebenen Server die App-Oberfläche erreicht: nur solche auf diesem Rechner. Das spiegelt
 * `connect-src` in src-tauri/tauri.conf.json (der Test daneben hält beides zusammen); Einstellungsprüfung und
 * Transport benutzen genau diese eine Entscheidung. Andere Hosts würde die WebView erst beim Senden blockieren.
 */
export const LOCAL_ENDPOINT_HOSTS: readonly string[] = ["127.0.0.1", "localhost"];

export function isLocalEndpoint(url: URL): boolean {
  return LOCAL_ENDPOINT_HOSTS.includes(url.hostname.toLowerCase());
}
