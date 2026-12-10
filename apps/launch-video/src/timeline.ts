import { interpolate } from "remotion";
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

const MUSIC_UNDER_VOICE = 0.5;
const MUSIC_BETWEEN_VOICE = 0.7;
const MUSIC_OUTRO_SWELL = 0.9;
const MUSIC_DUCK_SECONDS = 0.3;
const MUSIC_RELEASE_SECONDS = 0.45;
const MUSIC_FADE_IN_SECONDS = 1.2;
const MUSIC_FADE_OUT_SECONDS = 1.6;

const MUSIC_KEYS: [frame: number, volume: number][] = (() => {
  const duck = Math.round(MUSIC_DUCK_SECONDS * FPS);
  const release = Math.round(MUSIC_RELEASE_SECONDS * FPS);
  const keys: [number, number][] = [[0, 0]];
  let sceneStart = 0;
  voiceover.clips.forEach((clip, index) => {
    const from = sceneStart + SCENES[index].audioFrom;
    const to = from + Math.ceil(clip.durationInSeconds * FPS);
    sceneStart += SCENES[index].durationInFrames;
    if (index === 0) keys.push([from + Math.round(MUSIC_FADE_IN_SECONDS * FPS), MUSIC_UNDER_VOICE]);
    else keys.push([from - duck, MUSIC_BETWEEN_VOICE], [from, MUSIC_UNDER_VOICE]);
    keys.push([to, MUSIC_UNDER_VOICE]);
    keys.push([to + release, index === voiceover.clips.length - 1 ? MUSIC_OUTRO_SWELL : MUSIC_BETWEEN_VOICE]);
  });
  keys.push([TOTAL_FRAMES - Math.round(MUSIC_FADE_OUT_SECONDS * FPS), MUSIC_OUTRO_SWELL], [TOTAL_FRAMES, 0]);
  return keys;
})();

export const musicVolume = (frame: number): number =>
  interpolate(frame, MUSIC_KEYS.map(([at]) => at), MUSIC_KEYS.map(([, volume]) => volume), {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

export function sceneDuration(id: SceneId): number {
  const scene = SCENES.find((entry) => entry.id === id);
  if (!scene) throw new Error(`Missing voiceover clip for ${id}`);
  return scene.durationInFrames;
}
