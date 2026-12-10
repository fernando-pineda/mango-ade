import React from "react";
import { AbsoluteFill, Html5Audio, Sequence, Series, staticFile } from "remotion";
import { Backdrop } from "./components/Stage";
import { BrowserScene } from "./scenes/BrowserScene";
import { HookScene } from "./scenes/HookScene";
import { MobileScene } from "./scenes/MobileScene";
import { OutroScene } from "./scenes/OutroScene";
import { TasksScene } from "./scenes/TasksScene";
import { WorkspaceScene } from "./scenes/WorkspaceScene";
import { SCENES, musicVolume, type SceneId } from "./timeline";

const SCENE_COMPONENTS: Record<SceneId, React.FC> = {
  hook: HookScene,
  workspace: WorkspaceScene,
  tasks: TasksScene,
  browser: BrowserScene,
  mobile: MobileScene,
  outro: OutroScene,
};

export const MeetMango: React.FC = () => (
  <AbsoluteFill>
    <Backdrop />
    <Html5Audio src={staticFile("audio/music-bed.mp3")} volume={musicVolume} />
    <Series>
      {SCENES.map((scene) => {
        const Scene = SCENE_COMPONENTS[scene.id];
        return (
          <Series.Sequence key={scene.id} durationInFrames={scene.durationInFrames} name={scene.id}>
            <Scene />
            <Sequence from={scene.audioFrom} name={`voice ${scene.id}`}>
              <Html5Audio src={staticFile(scene.audio)} />
            </Sequence>
          </Series.Sequence>
        );
      })}
    </Series>
  </AbsoluteFill>
);
