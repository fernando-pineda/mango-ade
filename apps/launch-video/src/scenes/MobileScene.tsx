import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame } from "remotion";
import { Caption } from "../components/Caption";
import { Phone } from "../components/Phone";
import { FPS, SPRING_DEVICE } from "../theme";

const PHONES = [
  { src: "captures/mobile/terminal-dark.png", x: -430, delay: 6, tilt: -4 },
  { src: "captures/mobile/tasks-dark.png", x: 0, delay: 0, tilt: 0 },
  { src: "captures/mobile/agent-dark.png", x: 430, delay: 12, tilt: 4 },
] as const;

export const MobileScene: React.FC = () => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill>
      <Caption title="Your agents, in your pocket" subtitle="Live terminals, the Tasks board, and instant handoff over Tailscale QUIC." />
      {PHONES.map((phone) => {
        const enter = spring({ frame: frame - phone.delay, fps: FPS, config: SPRING_DEVICE });
        const float = Math.sin((frame + phone.delay * 7) / 28) * 6;
        const scale = phone.x === 0 ? 1 : 0.9;
        return (
          <div
            key={phone.src}
            style={{
              position: "absolute",
              left: 960 + phone.x,
              top: 652,
              transform: `translate(-50%, -50%) translateY(${interpolate(enter, [0, 1], [760, float])}px) rotate(${phone.tilt * enter}deg) scale(${scale})`,
              zIndex: phone.x === 0 ? 2 : 1,
            }}
          >
            <Phone src={phone.src} width={350} />
          </div>
        );
      })}
    </AbsoluteFill>
  );
};
