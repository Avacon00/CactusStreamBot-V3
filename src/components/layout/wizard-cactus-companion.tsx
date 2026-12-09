import type { WizardPlatform } from "@/lib/wizard-progress";

export function WizardCactusCompanion({
  platforms,
  shielded,
  size = 64,
}: {
  platforms: readonly WizardPlatform[];
  shielded: boolean;
  size?: number;
}): React.JSX.Element {
  const hasTwitch = platforms.includes("twitch");
  const hasYoutube = platforms.includes("youtube");
  const hasObs = platforms.includes("obs");
  const hasDiscord = platforms.includes("discord");
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 88 88"
      aria-hidden="true"
      className="shrink-0"
    >
      {/* Pot */}
      <path
        d="M25 60h38l-4.5 19a3.5 3.5 0 0 1-3.4 2.7H32.9a3.5 3.5 0 0 1-3.4-2.7L25 60Z"
        fill="var(--cactus-pot)"
        stroke="var(--cactus-line)"
        strokeWidth="2.1"
      />
      <rect
        x="21"
        y="54.5"
        width="46"
        height="6.5"
        rx="3.25"
        fill="var(--cactus-pot2)"
        stroke="var(--cactus-line)"
        strokeWidth="2.1"
      />
      {/* Main Stem & Arms */}
      <path
        d="M34 54.5V30.5a10 10 0 0 1 20 0v24Z"
        fill="var(--cactus-body)"
        stroke="var(--cactus-line)"
        strokeWidth="2.1"
      />
      <path
        d="M34 42h-5.5a5.5 5.5 0 0 1-5.5-5.5v-6.5a4 4 0 0 1 8 0v4h3"
        fill="var(--cactus-body)"
        stroke="var(--cactus-line)"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <path
        d="M54 39.5h5.5a5.5 5.5 0 0 0 5.5-5.5v-8a4 4 0 0 0-8 0v5.5h-3"
        fill="var(--cactus-body)"
        stroke="var(--cactus-line)"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      {/* Dynamic Platform Blossoms */}
      {hasTwitch ? (
        <g className="wizard-blossom">
          <circle cx="44" cy="18" r="5" fill="#a970ff" stroke="var(--cactus-line)" strokeWidth="1.6" />
          <circle cx="44" cy="18" r="2" fill="#ffe19f" />
        </g>
      ) : null}
      {hasYoutube ? (
        <circle className="wizard-blossom" cx="27" cy="25" r="4" fill="#ff5c62" stroke="var(--cactus-line)" strokeWidth="1.6" />
      ) : null}
      {hasObs ? (
        <circle className="wizard-blossom" cx="61" cy="21" r="4" fill="#7cebb4" stroke="var(--cactus-line)" strokeWidth="1.6" />
      ) : null}
      {hasDiscord ? (
        <circle className="wizard-blossom" cx="51" cy="20.5" r="3.6" fill="#8dccf9" stroke="var(--cactus-line)" strokeWidth="1.5" />
      ) : null}
      {/* Cute Face */}
      <circle cx="40" cy="35" r="1.8" fill="var(--cactus-face)" />
      <circle cx="48" cy="35" r="1.8" fill="var(--cactus-face)" />
      <ellipse cx="37.2" cy="38.2" rx="2" ry="1.1" fill="var(--cactus-rosa)" />
      <ellipse cx="50.8" cy="38.2" rx="2" ry="1.1" fill="var(--cactus-rosa)" />
      <path
        d="M41 39.2c1.6 2 4.4 2 6 0"
        fill="none"
        stroke="var(--cactus-face)"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
      {/* Security Shield Badge on Pot */}
      {shielded ? (
        <g transform="translate(38, 63)">
          <path
            d="M6 0 12 2.2v4.6c0 4-2.6 7.3-6 8.6-3.4-1.3-6-4.6-6-8.6V2.2L6 0Z"
            fill="#ffe19f"
            stroke="var(--cactus-line)"
            strokeWidth="1.5"
          />
          <path d="M3.7 7.3 5.3 9l3.2-3.4" fill="none" stroke="var(--cactus-face)" strokeWidth="1.5" strokeLinecap="round" />
        </g>
      ) : null}
    </svg>
  );
}
