import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame } from "remotion";
import { FeatureCopy } from "../components/KineticText";
import { MangoPhoneFrame, PHONE_H, PHONE_W } from "../components/MangoPhoneFrame";
import {
  easeInOutCubic,
  FPS,
  progressBetween,
  SPRING_DEVICE,
  SPRING_UI,
  STUDIO,
  u,
} from "../theme";

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export const Scene5MobileShowcase: React.FC = () => {
  const frame = useCurrentFrame();

  const enterSpring = spring({
    frame,
    fps: FPS,
    config: SPRING_DEVICE,
  });

  const zoom1In = easeInOutCubic(progressBetween(frame, 44, 92));
  const zoom1Out = easeInOutCubic(progressBetween(frame, 178, 222));
  const zoom2In = easeInOutCubic(progressBetween(frame, 306, 348));
  const panKeysT = easeInOutCubic(progressBetween(frame, 368, 398));
  const exitOut = easeInOutCubic(progressBetween(frame, 434, 456));

  let scale = 1.0;
  scale = lerp(scale, 1.38, zoom1In);
  scale = lerp(scale, 1.0, zoom1Out);
  scale = lerp(scale, 1.32, zoom2In);

  let centerY = lerp(u(720), u(540), enterSpring);
  centerY = lerp(centerY, u(690), zoom1In);
  centerY = lerp(centerY, u(540), zoom1Out);
  centerY = lerp(centerY, u(655), zoom2In);
  centerY = lerp(centerY, u(425), panKeysT);
  centerY = lerp(centerY, u(500), exitOut);

  const centerX = lerp(u(1460), u(1395), enterSpring);
  const phoneOpacity =
    interpolate(enterSpring, [0, 0.35], [0, 1], { extrapolateRight: "clamp" }) *
    interpolate(exitOut, [0, 0.85], [1, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });

  const notifIn = spring({ frame: frame - 74, fps: FPS, config: SPRING_UI });
  const notifOut = spring({ frame: frame - 134, fps: FPS, config: SPRING_UI });
  const notificationProgress = Math.max(0, notifIn - notifOut);

  const drawerIn = spring({ frame: frame - 246, fps: FPS, config: SPRING_UI });
  const drawerOut = spring({ frame: frame - 306, fps: FPS, config: SPRING_UI });
  const drawerProgress = Math.max(0, drawerIn - drawerOut);

  const keysIn = spring({ frame: frame - 384, fps: FPS, config: SPRING_UI });
  const touchKeysProgress = keysIn;

  const view: "terminal" | "bot" = frame >= 312 && frame < 372 ? "bot" : "terminal";
  const sessionName: "release-v1" | "auth-refactor" =
    frame >= 134 && frame < 372 ? "auth-refactor" : "release-v1";

  let touch: { x: number; y: number; progress: number } | undefined;
  const taps = [
    { start: 126, x: u(194), y: u(96) },
    { start: 236, x: u(30), y: u(76) },
    { start: 298, x: u(136), y: u(346) },
    { start: 376, x: u(30), y: u(764) },
  ];
  for (const tap of taps) {
    if (frame >= tap.start && frame < tap.start + 18) {
      touch = { x: tap.x, y: tap.y, progress: (frame - tap.start) / 18 };
      break;
    }
  }

  return (
    <AbsoluteFill style={{ backgroundColor: STUDIO.bg, overflow: "hidden" }}>
      {frame < 226 ? (
        <div
          style={{
            position: "absolute",
            left: u(152),
            top: "50%",
            transform: "translateY(-50%)",
            zIndex: 10,
          }}
        >
          <FeatureCopy
            frame={frame}
            enterFrame={10}
            exitFrame={204}
            line1="On your"
            line2="iPhone too."
            subtitle="Your agents live in your pocket, a tap from any session."
            fontSize={u(80)}
            maxWidth={u(700)}
          />
        </div>
      ) : null}

      {frame >= 220 ? (
        <div
          style={{
            position: "absolute",
            left: u(152),
            top: "50%",
            transform: "translateY(-50%)",
            zIndex: 10,
          }}
        >
          <FeatureCopy
            frame={frame}
            enterFrame={228}
            exitFrame={432}
            line1="Terminals, bots"
            line2="or files."
            subtitle="Every session opens in a native touch workspace."
            fontSize={u(80)}
            maxWidth={u(700)}
          />
        </div>
      ) : null}

      <div
        style={{
          position: "absolute",
          left: centerX - PHONE_W / 2,
          top: centerY - PHONE_H / 2,
          transform: `scale(${scale})`,
          transformOrigin: "center center",
          opacity: phoneOpacity,
          willChange: "transform, opacity",
          zIndex: 20,
        }}
      >
        <MangoPhoneFrame
          frame={frame}
          view={view}
          sessionName={sessionName}
          notificationProgress={notificationProgress}
          drawerProgress={drawerProgress}
          touchKeysProgress={touchKeysProgress}
          touch={touch}
        />
      </div>
    </AbsoluteFill>
  );
};