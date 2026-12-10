import React from "react";
import { Composition, Still } from "remotion";
import { MeetMango } from "./MeetMango";
import { Poster } from "./Poster";
import { FPS, HEIGHT, WIDTH } from "./theme";
import { TOTAL_FRAMES } from "./timeline";

export const RemotionRoot: React.FC = () => (
  <>
    <Composition id="MeetMango" component={MeetMango} durationInFrames={TOTAL_FRAMES} fps={FPS} width={WIDTH} height={HEIGHT} />
    <Still id="MeetMangoPoster" component={Poster} width={WIDTH} height={HEIGHT} />
  </>
);
