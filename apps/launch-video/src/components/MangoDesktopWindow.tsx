import React from "react";
import { Img, staticFile } from "remotion";
import manifest from "../captures/manifest.json";
import { u } from "../theme";
import { MacCursor } from "./MangoBrand";

export const DESKTOP_W = u(1184);
export const DESKTOP_H = u(740);

const SOURCE_W = manifest.desktop.width;
const SOURCE_H = manifest.desktop.height;
const SCALE_X = DESKTOP_W / SOURCE_W;
const SCALE_Y = DESKTOP_H / SOURCE_H;

export function mapDesktopCoord(pt: { x: number; y: number }): { x: number; y: number } {
  return {
    x: pt.x * SCALE_X,
    y: pt.y * SCALE_Y,
  };
}

export interface DesktopWindowProps {
  captureSrc: string;
  previousCaptureSrc?: string;
  blendOpacity?: number;
  cursor: {
    x: number;
    y: number;
    opacity: number;
    clicking: boolean;
    ripple: number;
  };
}

const TRAFFIC_LIGHTS = [
  { color: "#FF5F56", border: "rgba(224, 68, 62, 0.85)" },
  { color: "#FFBD2E", border: "rgba(222, 161, 35, 0.85)" },
  { color: "#27C93F", border: "rgba(26, 171, 41, 0.85)" },
] as const;

export const MangoDesktopWindow: React.FC<DesktopWindowProps> = ({
  captureSrc,
  previousCaptureSrc,
  blendOpacity = 1,
  cursor,
}) => {
  const lightSize = 12 * SCALE_X;
  const lightGap = 8 * SCALE_X;
  const lightLeft = 16 * SCALE_X;
  const lightTop = 20 * SCALE_Y - lightSize / 2;

  return (
    <div
      style={{
        position: "relative",
        width: DESKTOP_W,
        height: DESKTOP_H,
        borderRadius: u(13),
        backgroundColor: "#141416",
        overflow: "hidden",
        boxShadow: `0 ${u(36)}px ${u(92)}px rgba(0, 0, 0, 0.26), 0 ${u(10)}px ${u(28)}px rgba(0, 0, 0, 0.14), 0 0 0 ${u(1)}px rgba(255, 255, 255, 0.14)`,
      }}
    >
      {previousCaptureSrc && blendOpacity < 1 ? (
        <Img
          src={staticFile(previousCaptureSrc)}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            display: "block",
          }}
        />
      ) : null}

      <Img
        src={staticFile(captureSrc)}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          display: "block",
          opacity: blendOpacity,
        }}
      />

      <div
        style={{
          position: "absolute",
          left: lightLeft,
          top: lightTop,
          display: "flex",
          alignItems: "center",
          gap: lightGap,
          pointerEvents: "none",
          zIndex: 20,
        }}
      >
        {TRAFFIC_LIGHTS.map((light) => (
          <div
            key={light.color}
            style={{
              width: lightSize,
              height: lightSize,
              borderRadius: "50%",
              backgroundColor: light.color,
              boxShadow: `inset 0 0 0 ${Math.max(1, 0.6 * SCALE_X)}px ${light.border}`,
            }}
          />
        ))}
      </div>

      <div
        style={{
          position: "absolute",
          inset: 0,
          borderRadius: u(13),
          boxShadow: `inset 0 0 0 ${u(1)}px rgba(255, 255, 255, 0.09)`,
          pointerEvents: "none",
          zIndex: 25,
        }}
      />

      <MacCursor
        x={cursor.x}
        y={cursor.y}
        opacity={cursor.opacity}
        clicking={cursor.clicking}
        ripple={cursor.ripple}
      />
    </div>
  );
};