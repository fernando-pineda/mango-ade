import React from "react";
import { AbsoluteFill, Sequence } from "remotion";
import { Scene1Intro } from "./scenes/Scene1Intro";
import { Scene2DesktopShowcase } from "./scenes/Scene2DesktopShowcase";
import { Scene5MobileShowcase } from "./scenes/Scene5MobileShowcase";
import { Scene7Outro } from "./scenes/Scene7Outro";
import { STUDIO } from "./theme";

export const MangoLaunchVideo: React.FC = () => {
  return (
    <AbsoluteFill style={{ backgroundColor: STUDIO.bg }}>
      <Sequence from={0} durationInFrames={150} name="Scene 1: Intro Title">
        <Scene1Intro />
      </Sequence>

      <Sequence from={144} durationInFrames={840} name="Scenes 2-4: Mac Desktop">
        <Scene2DesktopShowcase />
      </Sequence>

      <Sequence from={984} durationInFrames={456} name="Scenes 5-6: iPhone iOS">
        <Scene5MobileShowcase />
      </Sequence>

      <Sequence from={1440} durationInFrames={276} name="Scene 7: Outro">
        <Scene7Outro />
      </Sequence>
    </AbsoluteFill>
  );
};
