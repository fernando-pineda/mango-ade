import React from "react";
import { Composition } from "remotion";
import { MangoLaunchVideo } from "./MangoLaunchVideo";
import { FPS, HEIGHT, TOTAL_FRAMES, WIDTH } from "./theme";

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="MangoLaunchVideo"
      component={MangoLaunchVideo}
      durationInFrames={TOTAL_FRAMES}
      fps={FPS}
      width={WIDTH}
      height={HEIGHT}
    />
  );
};
