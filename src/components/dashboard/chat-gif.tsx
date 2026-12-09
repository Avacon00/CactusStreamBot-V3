/**
 * Ein Twitch-GIF im Chat-Widget. Das Bild liegt bei GIPHY; die Adresse aus der Nachricht bleibt unverändert
 * (Vorgabe von Twitch). Lädt es nicht, steht wie vorher der Titel da.
 */

import * as React from "react";

export function ChatGif({ url, title }: { url: string; title: string }): React.JSX.Element {
  const [failed, setFailed] = React.useState(false);
  if (failed) return <span>[{title}]</span>;
  return (
    <img
      src={url}
      alt={title}
      title={title}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      // Feste Höhe: Das Nachladen darf den mitlaufenden Chat nicht verschieben.
      className="my-1 block h-32 w-auto max-w-full select-none rounded-lg object-contain"
    />
  );
}
