import { useRef, type RefObject } from "react";
import { useCactusEyes } from "./use-cactus-eyes";

/**
 * Kaktus-Illustration des Dashboard-Hero (Redesign v3, Prototyp "Dein Stream läuft rund!").
 * Farben kommen aus den --cactus-* Variablen in index.css (Hell/Dunkel getrennt).
 * Dekorative Illustration mit beweglichen Pupillen.
 */
export function CactusIllustration({
  className,
  trackingAreaRef,
}: {
  className?: string;
  trackingAreaRef?: RefObject<HTMLElement | null>;
}): React.JSX.Element {
  const artRef = useRef<SVGSVGElement>(null);
  useCactusEyes(artRef, trackingAreaRef);

  return (
    <svg ref={artRef} viewBox="0 0 120 130" aria-hidden="true" className={className}>
      <circle
        cx="60"
        cy="68"
        r="56"
        opacity="0.7"
        style={{ fill: "var(--cactus-card)" }}
      />
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path
          d="M60 38V96"
          strokeWidth="46"
          style={{ stroke: "var(--cactus-line)" }}
        />
        <path
          d="M44 74H30V54"
          strokeWidth="20"
          style={{ stroke: "var(--cactus-line)" }}
        />
        <path
          d="M76 66H90V46"
          strokeWidth="20"
          style={{ stroke: "var(--cactus-line)" }}
        />
        <path
          d="M60 38V96"
          strokeWidth="40"
          style={{ stroke: "var(--cactus-body)" }}
        />
        <path
          d="M44 74H30V54"
          strokeWidth="14"
          style={{ stroke: "var(--cactus-body)" }}
        />
        <path
          d="M76 66H90V46"
          strokeWidth="14"
          style={{ stroke: "var(--cactus-body)" }}
        />
        <path
          d="M47 50V80"
          strokeWidth="4"
          style={{ stroke: "var(--cactus-hi)" }}
        />
      </g>
      <path
        d="M36 100h48l-6 24H42z"
        strokeWidth="3"
        strokeLinejoin="round"
        style={{ fill: "var(--cactus-pot)", stroke: "var(--cactus-line)" }}
      />
      <rect
        x="31"
        y="93"
        width="58"
        height="11"
        rx="5.5"
        strokeWidth="3"
        style={{ fill: "var(--cactus-pot2)", stroke: "var(--cactus-line)" }}
      />
      {[53, 67].map((x, index) => (
        <g key={x} className={index === 0 ? "cactus-eye cactus-eye-left" : "cactus-eye"}>
          <ellipse cx={x} cy="64" rx="5.5" ry="5" fill="var(--cactus-eye-fill)" stroke="var(--cactus-face)" strokeWidth="1.25" />
          <circle className="cactus-pupil" cx={x} cy="64" r="2.35" fill="var(--cactus-face)" />
        </g>
      ))}
      <g
        fill="none"
        strokeWidth="2.5"
        strokeLinecap="round"
        style={{ stroke: "var(--cactus-face)" }}
      >
        <path d="M56 73q4 5 8 0" />
      </g>
      <circle cx="48" cy="73" r="3.5" style={{ fill: "var(--cactus-rosa)" }} />
      <circle cx="72" cy="73" r="3.5" style={{ fill: "var(--cactus-rosa)" }} />
      <g
        strokeWidth="1.5"
        style={{ fill: "var(--cactus-rosa)", stroke: "var(--cactus-line)" }}
      >
        <circle cx="60" cy="13" r="4.5" />
        <circle cx="55" cy="18" r="4.5" />
        <circle cx="65" cy="18" r="4.5" />
        <circle cx="57" cy="24" r="4.5" />
        <circle cx="63" cy="24" r="4.5" />
      </g>
      <circle
        cx="60"
        cy="19"
        r="3.5"
        strokeWidth="1.5"
        style={{ fill: "var(--cactus-gelb)", stroke: "var(--cactus-line)" }}
      />
    </svg>
  );
}
