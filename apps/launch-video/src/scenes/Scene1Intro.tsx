import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame } from "remotion";
import { FPS, inter, SPRING_TEXT, STUDIO, u } from "../theme";

export const Scene1Intro: React.FC = () => {
  const frame = useCurrentFrame();

  const line1In = spring({
    frame: frame - 2,
    fps: FPS,
    config: SPRING_TEXT,
  });

  const line2In = spring({
    frame: frame - 34,
    fps: FPS,
    config: SPRING_TEXT,
  });

  const exitOut = spring({
    frame: frame - 128,
    fps: FPS,
    config: { damping: 24, stiffness: 220, mass: 0.85 },
  });

  const groupLift = interpolate(line2In, [0, 1], [u(58), 0]);
  const exitY = interpolate(exitOut, [0, 1], [0, -u(56)]);
  const exitOpacity = interpolate(exitOut, [0, 0.7], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const line1Y = interpolate(line1In, [0, 1], [115, 0]);
  const line2Y = interpolate(line2In, [0, 1], [115, 0]);

  return (
    <AbsoluteFill
      style={{
        backgroundColor: STUDIO.bg,
        alignItems: "center",
        justifyContent: "center",
        fontFamily: inter.fontFamily,
      }}
    >
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          transform: `translateY(${groupLift + exitY}px)`,
          opacity: exitOpacity,
        }}
      >
        <div style={{ overflow: "hidden", paddingBottom: u(10), marginBottom: -u(10) }}>
          <div
            style={{
              transform: `translateY(${line1Y}%)`,
              fontSize: u(106),
              fontWeight: 500,
              lineHeight: 1.08,
              letterSpacing: "-0.038em",
              color: STUDIO.ink,
            }}
          >
            <span>Your </span>
            <span style={{ color: STUDIO.inkMuted }}>agents,</span>
          </div>
        </div>

        <div style={{ overflow: "hidden", paddingBottom: u(10), marginBottom: -u(10), marginTop: u(4) }}>
          <div
            style={{
              transform: `translateY(${line2Y}%)`,
              opacity: interpolate(line2In, [0, 0.25], [0, 1], { extrapolateRight: "clamp" }),
              fontSize: u(106),
              fontWeight: 500,
              lineHeight: 1.08,
              letterSpacing: "-0.038em",
              color: STUDIO.ink,
            }}
          >
            now in Mango.
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
};