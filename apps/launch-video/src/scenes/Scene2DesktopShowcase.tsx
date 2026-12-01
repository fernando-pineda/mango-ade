import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame } from "remotion";
import { FeatureCopy } from "../components/KineticText";
import {
  BOT_PROMPT,
  DESKTOP_H,
  DESKTOP_W,
  MangoDesktopWindow,
} from "../components/MangoDesktopWindow";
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

function cursorSegment(
  frame: number,
  waypoints: readonly { f: number; x: number; y: number }[],
): { x: number; y: number } {
  if (frame <= waypoints[0].f) return { x: waypoints[0].x, y: waypoints[0].y };
  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    if (frame <= b.f) {
      const t = easeInOutCubic(progressBetween(frame, a.f, b.f));
      return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
    }
  }
  const last = waypoints[waypoints.length - 1];
  return { x: last.x, y: last.y };
}

function clickState(frame: number, clickFrames: readonly number[]) {
  for (const cf of clickFrames) {
    if (frame >= cf && frame < cf + 18) {
      return {
        clicking: frame < cf + 6,
        ripple: (frame - cf) / 18,
      };
    }
  }
  return { clicking: false, ripple: 0 };
}

const CURSOR_WAYPOINTS = [
  { f: 0, x: u(620), y: u(380) },
  { f: 34, x: u(620), y: u(380) },
  { f: 68, x: u(116), y: u(98) },
  { f: 96, x: u(116), y: u(98) },
  { f: 145, x: u(360), y: u(240) },
  { f: 248, x: u(420), y: u(200) },
  { f: 288, x: u(495), y: u(22) },
  { f: 325, x: u(560), y: u(110) },
  { f: 382, x: u(946), y: u(132) },
  { f: 428, x: u(946), y: u(132) },
  { f: 472, x: u(1090), y: u(22) },
  { f: 518, x: u(1090), y: u(22) },
  { f: 562, x: u(660), y: u(168) },
  { f: 672, x: u(660), y: u(168) },
  { f: 696, x: u(906), y: u(164) },
  { f: 745, x: u(906), y: u(164) },
  { f: 772, x: u(898), y: u(94) },
  { f: 840, x: u(820), y: u(260) },
] as const;

const CLICK_FRAMES = [72, 292, 394, 514, 566, 700, 776] as const;

export const Scene2DesktopShowcase: React.FC = () => {
  const frame = useCurrentFrame();

  const enterSpring = spring({
    frame,
    fps: FPS,
    config: SPRING_DEVICE,
  });

  const zoomInT = easeInOutCubic(progressBetween(frame, 84, 146));
  const panLeftT = easeInOutCubic(progressBetween(frame, 186, 248));
  const modalFramingT = easeInOutCubic(progressBetween(frame, 496, 540));
  const exitLeftT = easeInOutCubic(progressBetween(frame, 808, 840));

  let scale = 0.94;
  scale = lerp(scale, 1.38, zoomInT);
  scale = lerp(scale, 1.34, modalFramingT);

  let centerX = lerp(u(1440), u(1255), enterSpring);
  centerX = lerp(centerX, u(1455), zoomInT);
  centerX = lerp(centerX, u(470), panLeftT);
  centerX = lerp(centerX, u(505), modalFramingT);
  centerX = lerp(centerX, -u(850), exitLeftT);

  let centerY = u(540);
  centerY = lerp(centerY, u(560), zoomInT);
  centerY = lerp(centerY, u(600), modalFramingT);

  const windowOpacity =
    interpolate(enterSpring, [0, 0.35], [0, 1], { extrapolateRight: "clamp" }) *
    interpolate(exitLeftT, [0.4, 1], [1, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });

  const selectedSession =
    frame >= 778 ? "split-workers" : frame >= 72 ? "release-v1" : "launch-video";

  const activeTab = frame >= 292 && frame < 462 ? "browser" : "terminal";

  const browserOpen = spring({
    frame: frame - 292,
    fps: FPS,
    config: SPRING_UI,
  });
  const browserClose = spring({
    frame: frame - 458,
    fps: FPS,
    config: SPRING_UI,
  });
  const browserOpenProgress = Math.max(0, browserOpen - browserClose);

  const controlling = frame >= 394 && frame < 462;
  const takeControlHover = frame >= 372 && frame < 396;

  const botModalOpen = spring({
    frame: frame - 516,
    fps: FPS,
    config: SPRING_UI,
  });
  const botModalClose = spring({
    frame: frame - 778,
    fps: FPS,
    config: SPRING_UI,
  });
  const botModalProgress = Math.max(0, botModalOpen - botModalClose);

  const botTypedChars = Math.round(
    interpolate(frame, [574, 672], [0, BOT_PROMPT.length], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    }),
  );

  const botSubmitted = frame >= 700;
  const botStreamProgress = interpolate(frame, [702, 754], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const botOpenBtnHover = frame >= 764 && frame < 778;
  const workersSpawned = frame >= 778;

  const cursorPos = cursorSegment(frame, CURSOR_WAYPOINTS);
  const click = clickState(frame, CLICK_FRAMES);
  const cursorOpacity =
    interpolate(frame, [24, 38], [0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    }) *
    interpolate(frame, [798, 816], [1, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });

  return (
    <AbsoluteFill style={{ backgroundColor: STUDIO.bg, overflow: "hidden" }}>
      {frame < 245 ? (
        <div
          style={{
            position: "absolute",
            left: u(122),
            top: "50%",
            transform: "translateY(-50%)",
            zIndex: 10,
          }}
        >
          <FeatureCopy
            frame={frame}
            enterFrame={6}
            exitFrame={204}
            line1="All your"
            line2="agents."
            fontSize={u(80)}
          />
        </div>
      ) : null}

      {frame >= 238 && frame < 504 ? (
        <div
          style={{
            position: "absolute",
            left: u(1365),
            top: "50%",
            transform: "translateY(-50%)",
            zIndex: 10,
          }}
        >
          <FeatureCopy
            frame={frame}
            enterFrame={244}
            exitFrame={472}
            line1="One click"
            line2="to inspect."
            fontSize={u(76)}
          />
        </div>
      ) : null}

      {frame >= 488 ? (
        <div
          style={{
            position: "absolute",
            left: u(1365),
            top: "50%",
            transform: "translateY(-50%)",
            zIndex: 10,
          }}
        >
          <FeatureCopy
            frame={frame}
            enterFrame={494}
            exitFrame={804}
            line1="Just"
            line2="describe it."
            fontSize={u(76)}
          />
        </div>
      ) : null}

      <div
        style={{
          position: "absolute",
          left: centerX - DESKTOP_W / 2,
          top: centerY - DESKTOP_H / 2,
          transform: `scale(${scale})`,
          transformOrigin: "center center",
          opacity: windowOpacity,
          willChange: "transform, opacity",
          zIndex: 20,
        }}
      >
        <MangoDesktopWindow
          frame={frame}
          selectedSession={selectedSession}
          activeTab={activeTab}
          browserOpenProgress={browserOpenProgress}
          controlling={controlling}
          takeControlHover={takeControlHover}
          botModalProgress={botModalProgress}
          botTypedChars={botTypedChars}
          botSubmitted={botSubmitted}
          botStreamProgress={botStreamProgress}
          botOpenBtnHover={botOpenBtnHover}
          workersSpawned={workersSpawned}
          cursor={{
            x: cursorPos.x,
            y: cursorPos.y,
            opacity: cursorOpacity,
            clicking: click.clicking,
            ripple: click.ripple,
          }}
        />
      </div>
    </AbsoluteFill>
  );
};