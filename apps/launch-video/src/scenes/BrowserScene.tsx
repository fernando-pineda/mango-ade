import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { Caption } from "../components/Caption";
import { center, DESKTOP, DesktopWindow, fade, FULL_VIEW, viewAt } from "../components/Stage";

const pip = { scale: 3, focus: center(DESKTOP.dark.pip) };
const takeControl = { scale: 1.7, focus: { x: center(DESKTOP.dark.takeControl).x - 380, y: center(DESKTOP.dark.takeControl).y + 200 } };

export const BrowserScene: React.FC = () => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const beat = durationInFrames - 10;
  const view = viewAt(frame, [
    { at: 10, view: FULL_VIEW },
    { at: beat * 0.2, view: pip },
    { at: beat * 0.43, view: pip },
    { at: beat * 0.55, view: FULL_VIEW },
    { at: beat * 0.6, view: FULL_VIEW },
    { at: beat * 0.74, view: takeControl },
  ]);
  return (
    <AbsoluteFill>
      <Caption title="A browser beside every agent" subtitle="Watch it browse live, and take over in one click." />
      <DesktopWindow
        view={view}
        layers={[
          { src: "captures/desktop/agent-dark.png", opacity: 1 },
          { src: "captures/desktop/browser-dark.png", opacity: fade(frame, beat * 0.48) },
          { src: "captures/desktop/browser-control-dark.png", opacity: fade(frame, beat * 0.8, 6) },
        ]}
      />
    </AbsoluteFill>
  );
};
