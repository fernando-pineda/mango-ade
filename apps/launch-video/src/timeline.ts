import voiceover from "./voiceover/manifest.json";
import { FPS } from "./theme";

export type SceneId = "hook" | "workspace" | "tasks" | "browser" | "mobile" | "outro";

export type SceneTiming = {
  id: SceneId;
  audio: string;
  audioFrom: number;
  durationInFrames: number;
};

const LEAD_SECONDS = 0.4;
const TAIL_SECONDS = 0.55;
const OUTRO_HOLD_SECONDS = 1.6;

export const SCENES: SceneTiming[] = voiceover.clips.map((clip) => ({
  id: clip.id as SceneId,
  audio: clip.file,
  audioFrom: Math.round(LEAD_SECONDS * FPS),
  durationInFrames: Math.ceil(
    (LEAD_SECONDS + clip.durationInSeconds + TAIL_SECONDS + (clip.id === "outro" ? OUTRO_HOLD_SECONDS : 0)) * FPS,
  ),
}));

export const TOTAL_FRAMES = SCENES.reduce((sum, scene) => sum + scene.durationInFrames, 0);

export function sceneDuration(id: SceneId): number {
  const scene = SCENES.find((entry) => entry.id === id);
  if (!scene) throw new Error(`Missing voiceover clip for ${id}`);
  return scene.durationInFrames;
}
