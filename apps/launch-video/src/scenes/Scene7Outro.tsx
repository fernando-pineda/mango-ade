import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame } from "remotion";
import { MangoAppIcon } from "../components/MangoBrand";
import { FPS, inter, SPRING_TEXT, STUDIO, u } from "../theme";

function beatAnim(frame: number, enterAt: number, exitAt?: number) {
  const enter = spring({
    frame: frame - enterAt,
    fps: FPS,
    config: SPRING_TEXT,
  });
  const exit =
    exitAt !== undefined
      ? spring({
          frame: frame - exitAt,
          fps: FPS,
          config: { damping: 24, stiffness: 230, mass: 0.85 },
        })
      : 0;

  const opacity =
    interpolate(enter, [0, 0.5], [0, 1], { extrapolateRight: "clamp" }) *
    interpolate(exit, [0, 0.7], [1, 0], { extrapolateRight: "clamp" });

  const y =
    interpolate(enter, [0, 1], [u(18), 0]) -
    interpolate(exit, [0, 1], [0, u(16)]);

  const scale = interpolate(enter, [0, 1], [0.97, 1]);
  return { opacity, y, scale };
}

export const Scene7Outro: React.FC = () => {
  const frame = useCurrentFrame();

  const beat1 = beatAnim(frame, 4, 78);
  const beat2 = beatAnim(frame, 92, 152);
  const beat3 = beatAnim(frame, 166);

  return (
    <AbsoluteFill
      style={{
        backgroundColor: STUDIO.outroBg,
        alignItems: "center",
        justifyContent: "center",
        fontFamily: inter.fontFamily,
      }}
    >
      {frame < 94 ? (
        <div
          style={{
            position: "absolute",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: u(8),
            opacity: beat1.opacity,
            transform: `translateY(${beat1.y}px) scale(${beat1.scale})`,
          }}
        >
          <div
            style={{
              fontSize: u(66),
              fontWeight: 500,
              letterSpacing: "-0.032em",
              color: STUDIO.ink,
            }}
          >
            Available on Mac and iPhone
          </div>
          <div
            style={{
              fontSize: u(56),
              fontWeight: 400,
              letterSpacing: "-0.025em",
              color: STUDIO.inkMuted,
            }}
          >
            v1.0.0
          </div>
        </div>
      ) : null}

      {frame >= 88 && frame < 168 ? (
        <div
          style={{
            position: "absolute",
            display: "flex",
            alignItems: "center",
            gap: u(20),
            opacity: beat2.opacity,
            transform: `translateY(${beat2.y}px) scale(${beat2.scale})`,
          }}
        >
          <MangoAppIcon size={u(86)} />
          <div
            style={{
              fontSize: u(74),
              fontWeight: 600,
              letterSpacing: "-0.036em",
              color: STUDIO.ink,
            }}
          >
            Mango
          </div>
        </div>
      ) : null}

      {frame >= 162 ? (
        <div
          style={{
            position: "absolute",
            opacity: beat3.opacity,
            transform: `translateY(${beat3.y}px) scale(${beat3.scale})`,
            fontSize: u(52),
            fontWeight: 500,
            letterSpacing: "-0.025em",
            color: STUDIO.ink,
          }}
        >
          github.com/fernando-pineda/mango-ade
        </div>
      ) : null}
    </AbsoluteFill>
  );
};