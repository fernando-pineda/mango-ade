import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { MangoLogo } from "../components/MangoBrand";
import { AvatarBurst, DesktopWindow } from "../components/Stage";
import { FPS, inter, SPRING_DEVICE, SPRING_TEXT, STUDIO } from "../theme";

export const HookScene: React.FC = () => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const rise = durationInFrames - 70;
  const logo = spring({ frame, fps: FPS, config: SPRING_TEXT });
  const title = spring({ frame: frame - 6, fps: FPS, config: SPRING_TEXT });
  const subtitle = spring({ frame: frame - 26, fps: FPS, config: SPRING_TEXT });
  const windowIn = spring({ frame: frame - rise, fps: FPS, config: SPRING_DEVICE });
  const textOut = interpolate(frame, [rise, rise + 30], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

  return (
    <AbsoluteFill style={{ fontFamily: inter.fontFamily }}>
      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "center",
          opacity: 1 - textOut,
          transform: `translateY(${-120 * textOut}px)`,
        }}
      >
        <div style={{ transform: `scale(${0.6 + 0.4 * logo})`, opacity: logo, color: STUDIO.accent }}>
          <MangoLogo size={92} />
        </div>
        <div
          style={{
            marginTop: 26,
            fontSize: 132,
            fontWeight: 600,
            letterSpacing: "-0.045em",
            color: STUDIO.ink,
            opacity: title,
            transform: `translateY(${(1 - title) * 40}px)`,
          }}
        >
          Meet Mango.
        </div>
        <div
          style={{
            marginTop: 18,
            maxWidth: 1180,
            textAlign: "center",
            fontSize: 38,
            lineHeight: 1.3,
            letterSpacing: "-0.02em",
            color: STUDIO.inkMuted,
            opacity: subtitle,
            transform: `translateY(${(1 - subtitle) * 30}px)`,
          }}
        >
          The workspace for orchestrating coding agents across your Mac, your VPS, and your iPhone.
        </div>
      </AbsoluteFill>
      {frame >= rise ? (
        <DesktopWindow layers={[{ src: "captures/desktop/agent-dark.png", opacity: 1 }]} lift={(1 - windowIn) * 900}>
          <AvatarBurst frame={frame} opacity={1} />
        </DesktopWindow>
      ) : null}
    </AbsoluteFill>
  );
};
