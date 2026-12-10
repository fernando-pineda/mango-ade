import React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { Caption } from "../components/Caption";
import { AvatarBurst, center, DESKTOP, DesktopWindow, fade, FULL_VIEW, viewAt } from "../components/Stage";

const avatars = { scale: 1.9, focus: center(DESKTOP.dark.avatarClip) };

export const WorkspaceScene: React.FC = () => {
  const frame = useCurrentFrame();
  const view = viewAt(frame, [
    { at: 12, view: FULL_VIEW },
    { at: 50, view: avatars },
    { at: 100, view: avatars },
    { at: 132, view: FULL_VIEW },
  ]);
  const split = fade(frame, 118);
  const splitLight = fade(frame, 172);
  const agentLight = fade(frame, 214);
  return (
    <AbsoluteFill>
      <Caption title="Persistent orchestrator agents" subtitle="Animated avatars, live terminals, and split panes, in light or dark." enter={16} />
      <DesktopWindow
        view={view}
        layers={[
          { src: "captures/desktop/agent-dark.png", opacity: 1 },
          { src: "captures/desktop/split-dark.png", opacity: split },
          { src: "captures/desktop/split-light.png", opacity: splitLight },
          { src: "captures/desktop/agent-light.png", opacity: agentLight },
        ]}
      >
        <AvatarBurst frame={frame} opacity={1 - split} />
      </DesktopWindow>
    </AbsoluteFill>
  );
};
