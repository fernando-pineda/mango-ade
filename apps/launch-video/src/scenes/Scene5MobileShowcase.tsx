import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame } from "remotion";
import manifest from "../captures/manifest.json";
import { FeatureCopy } from "../components/KineticText";
import {
  MangoPhoneFrame,
  mapMobileCoord,
  PHONE_H,
  PHONE_W,
} from "../components/MangoPhoneFrame";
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

const M = {
  notificationBanner: mapMobileCoord({ x: 195, y: 92 }),
  drawerToggle: mapMobileCoord(manifest.mobile.coords.drawerToggle),
  drawerShipper: mapMobileCoord(manifest.mobile.coords.drawerShipper),
  drawerFiles: mapMobileCoord(manifest.mobile.coords.drawerFiles),
  composerToggle: mapMobileCoord(manifest.mobile.coords.composerToggle),
};

interface MobileBeat {
  start: number;
  src: string;
  fadeFrames: number;
}

const MOBILE_BEATS: readonly MobileBeat[] = [
  { start: 0, src: "captures/mobile/01-release-v1.png", fadeFrames: 0 },
  { start: 134, src: "captures/mobile/02-auth-refactor.png", fadeFrames: 7 },
  { start: 244, src: "captures/mobile/03-drawer-open.png", fadeFrames: 7 },
  { start: 300, src: "captures/mobile/04-bot-view.png", fadeFrames: 7 },
  { start: 344, src: "captures/mobile/05-files-view.png", fadeFrames: 7 },
  { start: 374, src: "captures/mobile/01-release-v1.png", fadeFrames: 6 },
  { start: 392, src: "captures/mobile/06-terminal-keys.png", fadeFrames: 7 },
];

function resolveMobileCapture(frame: number): {
  src: string;
  prevSrc?: string;
  blendOpacity: number;
} {
  let idx = 0;
  for (let i = 0; i < MOBILE_BEATS.length; i++) {
    if (frame >= MOBILE_BEATS[i].start) idx = i;
  }
  const current = MOBILE_BEATS[idx];
  const prev = idx > 0 ? MOBILE_BEATS[idx - 1] : undefined;
  if (!prev || current.fadeFrames <= 0) {
    return { src: current.src, blendOpacity: 1 };
  }
  const blendOpacity = interpolate(
    frame,
    [current.start, current.start + current.fadeFrames],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  return { src: current.src, prevSrc: prev.src, blendOpacity };
}

const TAPS = [
  { start: 126, ...M.notificationBanner },
  { start: 236, ...M.drawerToggle },
  { start: 292, ...M.drawerShipper },
  { start: 384, ...M.composerToggle },
] as const;

export const Scene5MobileShowcase: React.FC = () => {
  const frame = useCurrentFrame();

  const enterSpring = spring({
    frame,
    fps: FPS,
    config: SPRING_DEVICE,
  });

  const zoom1In = easeInOutCubic(progressBetween(frame, 44, 92));
  const zoom1Out = easeInOutCubic(progressBetween(frame, 178, 222));
  const zoom2In = easeInOutCubic(progressBetween(frame, 298, 342));
  const panKeysT = easeInOutCubic(progressBetween(frame, 374, 404));
  const exitOut = easeInOutCubic(progressBetween(frame, 434, 456));

  let scale = 1.0;
  scale = lerp(scale, 1.34, zoom1In);
  scale = lerp(scale, 1.0, zoom1Out);
  scale = lerp(scale, 1.28, zoom2In);

  let centerY = lerp(u(720), u(540), enterSpring);
  centerY = lerp(centerY, u(665), zoom1In);
  centerY = lerp(centerY, u(540), zoom1Out);
  centerY = lerp(centerY, u(635), zoom2In);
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

  let touch: { x: number; y: number; progress: number } | undefined;
  for (const tap of TAPS) {
    if (frame >= tap.start && frame < tap.start + 18) {
      touch = { x: tap.x, y: tap.y, progress: (frame - tap.start) / 18 };
      break;
    }
  }

  const capture = resolveMobileCapture(frame);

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
            enterFrame={232}
            exitFrame={430}
            line1="Terminals, bots"
            line2="or files."
            subtitle="Every session opens in a native touch workspace."
            fontSize={u(76)}
            maxWidth={u(720)}
          />
        </div>
      ) : null}

      <div
        style={{
          position: "absolute",
          left: centerX - PHONE_W / 2,
          top: centerY - PHONE_H / 2,
          width: PHONE_W,
          height: PHONE_H,
          transform: `scale(${scale})`,
          transformOrigin: "center center",
          opacity: phoneOpacity,
          willChange: "transform, opacity",
        }}
      >
        <MangoPhoneFrame
          captureSrc={capture.src}
          previousCaptureSrc={capture.prevSrc}
          blendOpacity={capture.blendOpacity}
          notificationProgress={notificationProgress}
          touch={touch}
        />
      </div>
    </AbsoluteFill>
  );
};