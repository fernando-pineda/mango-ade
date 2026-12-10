import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { MangoLogo } from "../components/MangoBrand";
import { FPS, inter, mono, SPRING_TEXT, STUDIO } from "../theme";

const INSTALL = "curl -fsSL https://raw.githubusercontent.com/fernando-pineda/mango-ade/develop/install.sh | sh";
const CHIPS = [
  { label: "One-line install", at: 60 },
  { label: "Native on macOS & iOS", at: 100 },
  { label: "Zero cloud lock-in", at: 150 },
] as const;

export const OutroScene: React.FC = () => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const logo = spring({ frame, fps: FPS, config: SPRING_TEXT });
  const title = spring({ frame: frame - 6, fps: FPS, config: SPRING_TEXT });
  const command = spring({ frame: frame - 40, fps: FPS, config: SPRING_TEXT });
  const out = interpolate(frame, [durationInFrames - 22, durationInFrames], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", fontFamily: inter.fontFamily, opacity: out }}>
      <div style={{ color: STUDIO.accent, opacity: logo, transform: `scale(${0.6 + 0.4 * logo})` }}>
        <MangoLogo size={88} />
      </div>
      <div
        style={{
          marginTop: 24,
          fontSize: 120,
          fontWeight: 600,
          letterSpacing: "-0.045em",
          color: STUDIO.ink,
          opacity: title,
          transform: `translateY(${(1 - title) * 40}px)`,
        }}
      >
        Meet Mango 2.0
      </div>
      <div
        style={{
          marginTop: 36,
          padding: "16px 26px",
          borderRadius: 18,
          border: `1px solid ${STUDIO.line}`,
          backgroundColor: "rgba(255, 255, 255, 0.04)",
          fontFamily: mono.fontFamily,
          fontSize: 23,
          color: STUDIO.ink,
          opacity: command,
          transform: `translateY(${(1 - command) * 24}px)`,
        }}
      >
        <span style={{ color: STUDIO.accent }}>$ </span>
        {INSTALL}
      </div>
      <div style={{ marginTop: 34, display: "flex", gap: 16 }}>
        {CHIPS.map((chip) => {
          const shown = spring({ frame: frame - chip.at, fps: FPS, config: SPRING_TEXT });
          return (
            <div
              key={chip.label}
              style={{
                padding: "12px 22px",
                borderRadius: 999,
                backgroundColor: "rgba(255, 138, 61, 0.12)",
                border: "1px solid rgba(255, 138, 61, 0.35)",
                color: STUDIO.ink,
                fontSize: 26,
                fontWeight: 500,
                opacity: shown,
                transform: `translateY(${(1 - shown) * 20}px)`,
              }}
            >
              {chip.label}
            </div>
          );
        })}
      </div>
      <div style={{ marginTop: 40, fontSize: 24, color: STUDIO.inkSubtle, opacity: command }}>github.com/fernando-pineda/mango-ade</div>
    </AbsoluteFill>
  );
};
