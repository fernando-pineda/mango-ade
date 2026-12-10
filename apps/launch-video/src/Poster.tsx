import React from "react";
import { AbsoluteFill } from "remotion";
import { MangoLogo } from "./components/MangoBrand";
import { Backdrop, DesktopWindow } from "./components/Stage";
import { inter, STUDIO } from "./theme";

export const Poster: React.FC = () => (
  <AbsoluteFill style={{ fontFamily: inter.fontFamily }}>
    <Backdrop />
    <div style={{ position: "absolute", top: 58, left: 0, right: 0, display: "flex", alignItems: "center", justifyContent: "center", gap: 22 }}>
      <div style={{ color: STUDIO.accent }}>
        <MangoLogo size={64} />
      </div>
      <div style={{ fontSize: 76, fontWeight: 600, letterSpacing: "-0.04em", color: STUDIO.ink }}>Meet Mango 2.0</div>
    </div>
    <DesktopWindow layers={[{ src: "captures/desktop/agent-dark.png", opacity: 1 }]} lift={40} />
  </AbsoluteFill>
);
