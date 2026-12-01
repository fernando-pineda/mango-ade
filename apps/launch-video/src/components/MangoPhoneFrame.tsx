import React from "react";
import { Wifi } from "lucide-react";
import { Img, interpolate, staticFile } from "remotion";
import manifest from "../captures/manifest.json";
import { inter, u } from "../theme";
import { MangoAppIcon, TouchIndicator } from "./MangoBrand";

export const SCREEN_W = u(372);
export const SCREEN_H = u(805);
const BEZEL = u(11);
export const PHONE_W = SCREEN_W + BEZEL * 2;
export const PHONE_H = SCREEN_H + BEZEL * 2;

const SCALE_X = SCREEN_W / manifest.mobile.width;
const SCALE_Y = SCREEN_H / manifest.mobile.height;

export function mapMobileCoord(pt: { x: number; y: number }): { x: number; y: number } {
  return {
    x: pt.x * SCALE_X,
    y: pt.y * SCALE_Y,
  };
}

export interface PhoneFrameProps {
  captureSrc: string;
  previousCaptureSrc?: string;
  blendOpacity?: number;
  notificationProgress: number;
  touch?: { x: number; y: number; progress: number };
}

export const MangoPhoneFrame: React.FC<PhoneFrameProps> = ({
  captureSrc,
  previousCaptureSrc,
  blendOpacity = 1,
  notificationProgress,
  touch,
}) => {
  const notifY = interpolate(notificationProgress, [0, 1], [-u(110), u(52)]);
  const notifOpacity = interpolate(notificationProgress, [0, 0.25], [0, 1], {
    extrapolateRight: "clamp",
  });

  return (
    <div
      style={{
        position: "relative",
        width: PHONE_W,
        height: PHONE_H,
        borderRadius: u(58),
        padding: BEZEL,
        background: "linear-gradient(145deg, #2D2D33 0%, #151518 48%, #212126 100%)",
        boxShadow: `0 ${u(42)}px ${u(104)}px rgba(0, 0, 0, 0.26), 0 ${u(12)}px ${u(28)}px rgba(0, 0, 0, 0.14), inset 0 0 0 ${u(1.5)}px rgba(255, 255, 255, 0.16)`,
        fontFamily: inter.fontFamily,
      }}
    >
      <div
        style={{
          position: "absolute",
          left: -u(3),
          top: u(170),
          width: u(3),
          height: u(52),
          borderRadius: `${u(2)}px 0 0 ${u(2)}px`,
          backgroundColor: "#2C2C30",
        }}
      />
      <div
        style={{
          position: "absolute",
          left: -u(3),
          top: u(238),
          width: u(3),
          height: u(52),
          borderRadius: `${u(2)}px 0 0 ${u(2)}px`,
          backgroundColor: "#2C2C30",
        }}
      />
      <div
        style={{
          position: "absolute",
          right: -u(3),
          top: u(200),
          width: u(3),
          height: u(76),
          borderRadius: `0 ${u(2)}px ${u(2)}px 0`,
          backgroundColor: "#2C2C30",
        }}
      />

      <div
        style={{
          position: "relative",
          width: SCREEN_W,
          height: SCREEN_H,
          borderRadius: u(48),
          backgroundColor: "#000000",
          overflow: "hidden",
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
            top: 0,
            left: 0,
            right: 0,
            height: u(48),
            padding: `${u(14)}px ${u(24)}px 0`,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            pointerEvents: "none",
            zIndex: 30,
          }}
        >
          <span
            style={{
              fontSize: u(14),
              fontWeight: 600,
              letterSpacing: "-0.01em",
              color: "#FFFFFF",
            }}
          >
            9:41
          </span>

          <div
            style={{
              position: "absolute",
              left: "50%",
              top: u(11),
              transform: "translateX(-50%)",
              width: u(108),
              height: u(31),
              borderRadius: u(18),
              backgroundColor: "#000000",
              boxShadow: `inset 0 0 0 ${u(0.75)}px rgba(255, 255, 255, 0.06)`,
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              paddingRight: u(10),
            }}
          >
            <div
              style={{
                width: u(9),
                height: u(9),
                borderRadius: "50%",
                background: "radial-gradient(circle at 35% 35%, #27324A, #080A10 70%)",
              }}
            />
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: u(6), color: "#FFFFFF" }}>
            <Wifi size={u(13)} strokeWidth={2.2} />
            <div
              style={{
                width: u(22),
                height: u(11),
                borderRadius: u(3),
                border: `${u(1.2)}px solid rgba(255, 255, 255, 0.6)`,
                padding: u(1.5),
                display: "flex",
                alignItems: "center",
              }}
            >
              <div
                style={{
                  width: "82%",
                  height: "100%",
                  borderRadius: u(1.5),
                  backgroundColor: "#FFFFFF",
                }}
              />
            </div>
          </div>
        </div>

        {notificationProgress > 0.01 ? (
          <div
            style={{
              position: "absolute",
              top: notifY,
              left: u(12),
              right: u(12),
              zIndex: 60,
              opacity: notifOpacity,
              borderRadius: u(22),
              backgroundColor: "rgba(32, 32, 37, 0.94)",
              border: `${u(1)}px solid rgba(255, 255, 255, 0.14)`,
              padding: `${u(11)}px ${u(13)}px`,
              boxShadow: `0 ${u(14)}px ${u(34)}px rgba(0, 0, 0, 0.52)`,
              display: "flex",
              alignItems: "center",
              gap: u(11),
            }}
          >
            <MangoAppIcon size={u(36)} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <span style={{ fontSize: u(13), fontWeight: 600, color: "#FFFFFF" }}>
                  Mango
                </span>
                <span style={{ fontSize: u(11), color: "rgba(255, 255, 255, 0.5)" }}>
                  now
                </span>
              </div>
              <div
                style={{
                  fontSize: u(12),
                  color: "rgba(255, 255, 255, 0.86)",
                  marginTop: u(2),
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                auth-refactor · 14 checks passed, ready
              </div>
            </div>
          </div>
        ) : null}

        <div
          style={{
            position: "absolute",
            left: "50%",
            bottom: u(8),
            transform: "translateX(-50%)",
            width: u(128),
            height: u(4.5),
            borderRadius: u(3),
            backgroundColor: "rgba(255, 255, 255, 0.42)",
            pointerEvents: "none",
            zIndex: 40,
          }}
        />

        {touch ? (
          <TouchIndicator x={touch.x} y={touch.y} progress={touch.progress} />
        ) : null}
      </div>
    </div>
  );
};