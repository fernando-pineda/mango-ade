import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { Caption } from "../components/Caption";
import { center, DESKTOP, DesktopWindow, fade, FULL_VIEW, viewAt } from "../components/Stage";

const columns = DESKTOP.dark.columns;
const boardTop = columns.in_progress.y + 190;
const inProgress = { scale: 1.8, focus: { x: center(columns.in_progress).x, y: boardTop } };
const reviewDone = { scale: 1.8, focus: { x: (center(columns.review).x + center(columns.done).x) / 2, y: boardTop } };
const scheduled = { scale: 1.55, focus: center(DESKTOP.dark.scheduled) };

export const TasksScene: React.FC = () => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const beat = durationInFrames - 10;
  const view = viewAt(frame, [
    { at: 16, view: FULL_VIEW },
    { at: beat * 0.18, view: inProgress },
    { at: beat * 0.33, view: inProgress },
    { at: beat * 0.46, view: reviewDone },
    { at: beat * 0.58, view: reviewDone },
    { at: beat * 0.71, view: scheduled },
    { at: beat * 0.86, view: scheduled },
    { at: beat, view: FULL_VIEW },
  ]);
  return (
    <AbsoluteFill>
      <Caption title="Tasks Kanban with live workers" subtitle="Backlog to Done, a live worker on every card, and scheduled tasks that run on their own." />
      <DesktopWindow
        view={view}
        layers={[
          { src: "captures/desktop/tasks-dark.png", opacity: 1 },
          { src: "captures/desktop/scheduled-dark.png", opacity: fade(frame, beat * 0.6) },
        ]}
      />
    </AbsoluteFill>
  );
};
