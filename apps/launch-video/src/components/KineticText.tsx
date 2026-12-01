import React from "react";
import { interpolate, spring } from "remotion";
import { FPS, inter, SPRING_TEXT, STUDIO, u } from "../theme";

export const MaskedLine: React.FC<{
  frame: number;
  enterFrame: number;
  exitFrame?: number;
  children: React.ReactNode;
  style?: React.CSSProperties;
}> = ({ frame, enterFrame, exitFrame, children, style }) => {
  const enterProgress = spring({
    frame: frame - enterFrame,
    fps: FPS,
    config: SPRING_TEXT,
  });

  const exitProgress =
    exitFrame !== undefined
      ? spring({
          frame: frame - exitFrame,
          fps: FPS,
          config: { damping: 24, stiffness: 240, mass: 0.8 },
        })
      : 0;

  const yPercent =
    interpolate(enterProgress, [0, 1], [118, 0]) +
    interpolate(exitProgress, [0, 1], [0, -118]);

  const opacity =
    interpolate(enterProgress, [0, 0.25], [0, 1], { extrapolateRight: "clamp" }) *
    interpolate(exitProgress, [0.4, 1], [1, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });

  return (
    <div
      style={{
        overflow: "hidden",
        paddingBottom: u(6),
        marginBottom: -u(6),
      }}
    >
      <div
        style={{
          transform: `translateY(${yPercent}%)`,
          opacity,
          willChange: "transform, opacity",
          ...style,
        }}
      >
        {children}
      </div>
    </div>
  );
};

export const FeatureCopy: React.FC<{
  frame: number;
  enterFrame: number;
  exitFrame: number;
  line1: string;
  line2: string;
  subtitle?: string;
  fontSize?: number;
  align?: "left" | "center";
  maxWidth?: number;
}> = ({
  frame,
  enterFrame,
  exitFrame,
  line1,
  line2,
  subtitle,
  fontSize = u(76),
  align = "left",
  maxWidth,
}) => {
  const subEnter = spring({
    frame: frame - (enterFrame + 10),
    fps: FPS,
    config: SPRING_TEXT,
  });
  const subExit = spring({
    frame: frame - exitFrame,
    fps: FPS,
    config: { damping: 24, stiffness: 240, mass: 0.8 },
  });
  const subOpacity =
    interpolate(subEnter, [0, 1], [0, 1]) *
    interpolate(subExit, [0, 0.7], [1, 0], { extrapolateRight: "clamp" });
  const subY =
    interpolate(subEnter, [0, 1], [u(16), 0]) -
    interpolate(subExit, [0, 1], [0, u(12)]);

  return (
    <div
      style={{
        fontFamily: inter.fontFamily,
        textAlign: align,
        maxWidth,
      }}
    >
      <MaskedLine frame={frame} enterFrame={enterFrame} exitFrame={exitFrame}>
        <div
          style={{
            fontSize,
            fontWeight: 500,
            lineHeight: 1.07,
            letterSpacing: "-0.036em",
            color: STUDIO.ink,
          }}
        >
          {line1}
        </div>
      </MaskedLine>
      <MaskedLine frame={frame} enterFrame={enterFrame + 5} exitFrame={exitFrame + 3}>
        <div
          style={{
            fontSize,
            fontWeight: 500,
            lineHeight: 1.07,
            letterSpacing: "-0.036em",
            color: STUDIO.inkMuted,
          }}
        >
          {line2}
        </div>
      </MaskedLine>
      {subtitle ? (
        <div
          style={{
            marginTop: u(22),
            fontSize: u(25),
            fontWeight: 400,
            lineHeight: 1.4,
            letterSpacing: "-0.015em",
            color: STUDIO.inkSubtle,
            opacity: subOpacity,
            transform: `translateY(${subY}px)`,
          }}
        >
          {subtitle}
        </div>
      ) : null}
    </div>
  );
};
