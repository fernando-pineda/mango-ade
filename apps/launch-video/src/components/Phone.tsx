import React from "react";
import { Img, staticFile } from "remotion";
import manifest from "../captures/manifest.json";

export const Phone: React.FC<{ src: string; width: number }> = ({ src, width }) => {
  const k = width / manifest.mobile.width;
  const bezel = 11 * k;
  const height = manifest.mobile.height * k;
  return (
    <div
      style={{
        position: "relative",
        width: width + bezel * 2,
        height: height + bezel * 2,
        padding: bezel,
        borderRadius: 58 * k,
        background: "linear-gradient(145deg, #2D2D33 0%, #151518 48%, #212126 100%)",
        boxShadow: `0 ${40 * k}px ${100 * k}px rgba(0, 0, 0, 0.5), inset 0 0 0 ${1.5 * k}px rgba(255, 255, 255, 0.16)`,
      }}
    >
      <div style={{ position: "relative", width, height, borderRadius: 48 * k, overflow: "hidden", backgroundColor: "#000" }}>
        <Img src={staticFile(src)} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />
        <div
          style={{
            position: "absolute",
            top: 11 * k,
            left: "50%",
            transform: "translateX(-50%)",
            width: 110 * k,
            height: 32 * k,
            borderRadius: 18 * k,
            backgroundColor: "#000",
          }}
        />
        <div
          style={{
            position: "absolute",
            bottom: 8 * k,
            left: "50%",
            transform: "translateX(-50%)",
            width: 128 * k,
            height: 4.5 * k,
            borderRadius: 3 * k,
            backgroundColor: "rgba(127, 127, 127, 0.6)",
          }}
        />
      </div>
    </div>
  );
};
