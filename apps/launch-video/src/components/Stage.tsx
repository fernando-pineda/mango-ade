import React from "react";
import { AbsoluteFill, Img, interpolate, staticFile } from "remotion";
import manifest from "../captures/manifest.json";
import { easeInOutCubic, FPS, STUDIO } from "../theme";

export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; width: number; height: number };
export type View = { scale: number; focus: Point };
export type Layer = { src: string; opacity: number };

export const CAPTURE = { width: manifest.desktop.width, height: manifest.desktop.height };
export const DESKTOP = manifest.desktop.coords;
export const WINDOW_WIDTH = 1360;
export const STAGE_TOP = 196;
export const STAGE_CENTER: Point = { x: 960, y: 640 };
export const FULL_VIEW: View = { scale: 1, focus: { x: CAPTURE.width / 2, y: CAPTURE.height / 2 } };

export function center(rect: Rect): Point {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

export function viewAt(frame: number, keys: readonly { at: number; view: View }[]): View {
  if (keys.some((key, index) => index > 0 && key.at <= keys[index - 1].at)) throw new Error("Camera keys must be ascending");
  const next = keys.findIndex((key) => key.at > frame);
  if (next === 0) return keys[0].view;
  if (next === -1) return keys[keys.length - 1].view;
  const from = keys[next - 1];
  const to = keys[next];
  const t = easeInOutCubic((frame - from.at) / (to.at - from.at));
  return {
    scale: from.view.scale + (to.view.scale - from.view.scale) * t,
    focus: {
      x: from.view.focus.x + (to.view.focus.x - from.view.focus.x) * t,
      y: from.view.focus.y + (to.view.focus.y - from.view.focus.y) * t,
    },
  };
}

export function fade(frame: number, start: number, length = 12): number {
  return interpolate(frame, [start, start + length], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
}

export const Backdrop: React.FC = () => (
  <AbsoluteFill
    style={{
      backgroundColor: STUDIO.bg,
      backgroundImage: `radial-gradient(1100px 620px at 50% 8%, ${STUDIO.glow}, transparent 70%)`,
    }}
  />
);

export const DesktopWindow: React.FC<{
  layers: readonly Layer[];
  view?: View;
  lift?: number;
  children?: React.ReactNode;
}> = ({ layers, view = FULL_VIEW, lift = 0, children }) => {
  const k = WINDOW_WIDTH / CAPTURE.width;
  const height = CAPTURE.height * k;
  const tx = -view.scale * k * (view.focus.x - CAPTURE.width / 2);
  const ty = -view.scale * k * (view.focus.y - CAPTURE.height / 2) + lift;
  return (
    <div style={{ position: "absolute", top: STAGE_TOP, left: 0, right: 0, bottom: 0, overflow: "hidden" }}>
      <div
        style={{
          position: "absolute",
          left: STAGE_CENTER.x - WINDOW_WIDTH / 2,
          top: STAGE_CENTER.y - STAGE_TOP - height / 2,
          width: WINDOW_WIDTH,
          height,
          transform: `translate(${tx}px, ${ty}px) scale(${view.scale})`,
          borderRadius: 22,
          overflow: "hidden",
          backgroundColor: "#0E0E10",
          boxShadow: "0 40px 120px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.12)",
        }}
      >
        {layers.map((layer) =>
          layer.opacity > 0 ? (
            <Img
              key={layer.src}
              src={staticFile(layer.src)}
              style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: layer.opacity }}
            />
          ) : null,
        )}
        <div
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: CAPTURE.width,
            height: CAPTURE.height,
            transform: `scale(${k})`,
            transformOrigin: "0 0",
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
};

export const AvatarBurst: React.FC<{ frame: number; opacity: number }> = ({ frame, opacity }) => {
  const clip = DESKTOP.dark.avatarClip;
  const count = manifest.avatars.frames;
  const step = Math.floor((frame / FPS) * 1000 / manifest.avatars.intervalMs) % (count * 2 - 2);
  const index = step < count ? step : count * 2 - 2 - step;
  if (opacity <= 0) return null;
  return (
    <Img
      src={staticFile(`captures/desktop/avatars/${String(index).padStart(2, "0")}.jpg`)}
      style={{ position: "absolute", left: clip.x, top: clip.y, width: clip.width, height: clip.height, opacity }}
    />
  );
};
