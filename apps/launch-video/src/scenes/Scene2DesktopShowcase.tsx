import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame } from "remotion";
import manifest from "../captures/manifest.json";
import { FeatureCopy } from "../components/KineticText";
import {
  DESKTOP_H,
  DESKTOP_W,
  MangoDesktopWindow,
  mapDesktopCoord,
} from "../components/MangoDesktopWindow";
import {
  easeInOutCubic,
  FPS,
  progressBetween,
  SPRING_DEVICE,
  STUDIO,
  u,
} from "../theme";

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

const C = {
  idle: mapDesktopCoord({ x: 740, y: 420 }),
  releaseRow: mapDesktopCoord(manifest.desktop.coords.releaseRow),
  terminalRest: mapDesktopCoord({ x: 560, y: 300 }),
  newTabBtn: mapDesktopCoord(manifest.desktop.coords.newTabBtn),
  newBrowserItem: mapDesktopCoord(manifest.desktop.coords.newBrowserItem),
  takeControlBtn: mapDesktopCoord(manifest.desktop.coords.takeControlBtn),
  shipperRow: mapDesktopCoord(manifest.desktop.coords.shipperRow),
  botComposer: mapDesktopCoord(manifest.desktop.coords.botComposer),
  botSendBtn: mapDesktopCoord(manifest.desktop.coords.botSendBtn),
  apiWorkerRow: mapDesktopCoord(manifest.desktop.coords.apiWorkerRow),
  finalRest: mapDesktopCoord({ x: 640, y: 340 }),
};

const CURSOR_WAYPOINTS = [
  { f: 0, ...C.idle },
  { f: 34, ...C.idle },
  { f: 66, ...C.releaseRow },
  { f: 92, ...C.releaseRow },
  { f: 148, ...C.terminalRest },
  { f: 248, ...C.terminalRest },
  { f: 284, ...C.newTabBtn },
  { f: 294, ...C.newTabBtn },
  { f: 318, ...C.newBrowserItem },
  { f: 334, ...C.newBrowserItem },
  { f: 388, ...C.takeControlBtn },
  { f: 446, ...C.takeControlBtn },
  { f: 498, ...C.shipperRow },
  { f: 514, ...C.shipperRow },
  { f: 546, ...C.botComposer },
  { f: 644, ...C.botComposer },
  { f: 672, ...C.botSendBtn },
  { f: 736, ...C.botSendBtn },
  { f: 772, ...C.apiWorkerRow },
  { f: 794, ...C.apiWorkerRow },
  { f: 840, ...C.finalRest },
] as const;

const CLICK_FRAMES = [70, 288, 322, 394, 504, 550, 676, 778] as const;

interface CaptureBeat {
  start: number;
  src: string;
  fadeFrames?: number;
}

const TYPING_BEATS: CaptureBeat[] = Array.from(
  { length: manifest.desktop.typingSteps },
  (_, index) => ({
    start: 556 + index * 9,
    src: `captures/desktop/07-bot-type-${String(index + 1).padStart(2, "0")}.png`,
    fadeFrames: 0,
  }),
);

const DESKTOP_BEATS: CaptureBeat[] = [
  { start: 0, src: "captures/desktop/01-launch-video.png", fadeFrames: 0 },
  { start: 70, src: "captures/desktop/02-release-v1.png", fadeFrames: 6 },
  { start: 288, src: "captures/desktop/03-tab-menu.png", fadeFrames: 5 },
  { start: 322, src: "captures/desktop/04-browser-view.png", fadeFrames: 8 },
  { start: 394, src: "captures/desktop/05-browser-controlling.png", fadeFrames: 5 },
  { start: 504, src: "captures/desktop/06-bot-idle.png", fadeFrames: 8 },
  ...TYPING_BEATS,
  { start: 676, src: "captures/desktop/08-bot-stream-01.png", fadeFrames: 5 },
  { start: 704, src: "captures/desktop/08-bot-stream-02.png", fadeFrames: 6 },
  { start: 732, src: "captures/desktop/08-bot-stream-03.png", fadeFrames: 6 },
  { start: 778, src: "captures/desktop/09-workers-spawned.png", fadeFrames: 8 },
];

function resolveCapture(frame: number): {
  src: string;
  prevSrc?: string;
  blendOpacity: number;
} {
  let idx = 0;
  for (let i = 0; i < DESKTOP_BEATS.length; i++) {
    if (frame >= DESKTOP_BEATS[i].start) idx = i;
  }
  const current = DESKTOP_BEATS[idx];
  const prev = idx > 0 ? DESKTOP_BEATS[idx - 1] : undefined;
  const fade = current.fadeFrames ?? 0;
  if (!prev || fade <= 0) {
    return { src: current.src, blendOpacity: 1 };
  }
  const blendOpacity = interpolate(frame, [current.start, current.start + fade], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return { src: current.src, prevSrc: prev.src, blendOpacity };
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

export const Scene2DesktopShowcase: React.FC = () => {
  const frame = useCurrentFrame();

  const enterSpring = spring({
    frame,
    fps: FPS,
    config: SPRING_DEVICE,
  });

  const zoomInT = easeInOutCubic(progressBetween(frame, 88, 152));
  const panLeftT = easeInOutCubic(progressBetween(frame, 198, 258));
  const botFrameT = easeInOutCubic(progressBetween(frame, 466, 512));
  const exitLeftT = easeInOutCubic(progressBetween(frame, 808, 840));

  let scale = 0.88;
  scale = lerp(scale, 1.22, zoomInT);
  scale = lerp(scale, 1.12, panLeftT);
  scale = lerp(scale, 1.08, botFrameT);

  let centerX = lerp(u(1560), u(1320), enterSpring);
  centerX = lerp(centerX, u(1450), zoomInT);
  centerX = lerp(centerX, u(580), panLeftT);
  centerX = lerp(centerX, u(610), botFrameT);
  centerX = lerp(centerX, -u(860), exitLeftT);

  let centerY = u(540);
  centerY = lerp(centerY, u(560), zoomInT);
  centerY = lerp(centerY, u(550), panLeftT);
  centerY = lerp(centerY, u(548), botFrameT);

  const windowOpacity =
    interpolate(enterSpring, [0, 0.35], [0, 1], { extrapolateRight: "clamp" }) *
    interpolate(exitLeftT, [0.4, 1], [1, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });

  const capture = resolveCapture(frame);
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
            left: u(110),
            top: "50%",
            transform: "translateY(-50%)",
            zIndex: 10,
          }}
        >
          <FeatureCopy
            frame={frame}
            enterFrame={6}
            exitFrame={200}
            line1="All your"
            line2="agents."
            fontSize={u(80)}
          />
        </div>
      ) : null}

      {frame >= 242 && frame < 484 ? (
        <div
          style={{
            position: "absolute",
            right: u(96),
            top: "50%",
            transform: "translateY(-50%)",
            zIndex: 10,
          }}
        >
          <FeatureCopy
            frame={frame}
            enterFrame={254}
            exitFrame={456}
            line1="One click"
            line2="to inspect."
            fontSize={u(74)}
            maxWidth={u(460)}
          />
        </div>
      ) : null}

      {frame >= 478 ? (
        <div
          style={{
            position: "absolute",
            right: u(96),
            top: "50%",
            transform: "translateY(-50%)",
            zIndex: 10,
          }}
        >
          <FeatureCopy
            frame={frame}
            enterFrame={488}
            exitFrame={796}
            line1="Just"
            line2="describe it."
            fontSize={u(74)}
            maxWidth={u(460)}
          />
        </div>
      ) : null}

      <div
        style={{
          position: "absolute",
          left: centerX - DESKTOP_W / 2,
          top: centerY - DESKTOP_H / 2,
          width: DESKTOP_W,
          height: DESKTOP_H,
          transform: `scale(${scale})`,
          transformOrigin: "center center",
          opacity: windowOpacity,
          willChange: "transform, opacity",
        }}
      >
        <MangoDesktopWindow
          captureSrc={capture.src}
          previousCaptureSrc={capture.prevSrc}
          blendOpacity={capture.blendOpacity}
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