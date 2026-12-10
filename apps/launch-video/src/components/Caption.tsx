import React from "react";
import { interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { FPS, inter, SPRING_TEXT, STUDIO } from "../theme";

const MaskedLine: React.FC<{ frame: number; enter: number; exit: number; children: React.ReactNode }> = ({
  frame,
  enter,
  exit,
  children,
}) => {
  const enterProgress = spring({ frame: frame - enter, fps: FPS, config: SPRING_TEXT });
  const exitProgress = spring({ frame: frame - exit, fps: FPS, config: { damping: 24, stiffness: 240, mass: 0.8 } });
  const y = interpolate(enterProgress, [0, 1], [110, 0]) + interpolate(exitProgress, [0, 1], [0, -110]);
  return (
    <div style={{ overflow: "hidden", paddingBottom: 6, marginBottom: -6 }}>
      <div style={{ transform: `translateY(${y}%)` }}>{children}</div>
    </div>
  );
};

export const Caption: React.FC<{ title: string; subtitle: string; enter?: number }> = ({ title, subtitle, enter = 4 }) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const exit = durationInFrames - 14;
  return (
    <div
      style={{
        position: "absolute",
        top: 54,
        left: 0,
        right: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        textAlign: "center",
        fontFamily: inter.fontFamily,
        zIndex: 20,
      }}
    >
      <MaskedLine frame={frame} enter={enter} exit={exit}>
        <div style={{ fontSize: 58, fontWeight: 600, letterSpacing: "-0.035em", lineHeight: 1.08, color: STUDIO.ink }}>{title}</div>
      </MaskedLine>
      <MaskedLine frame={frame} enter={enter + 6} exit={exit + 2}>
        <div style={{ marginTop: 12, fontSize: 27, fontWeight: 400, letterSpacing: "-0.012em", color: STUDIO.inkMuted }}>{subtitle}</div>
      </MaskedLine>
    </div>
  );
};
