import React from "react";
import { Composition } from "remotion";
import { NoScrollLaunch } from "./NoScrollLaunch";

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="NoScrollLaunch"
      component={NoScrollLaunch}
      durationInFrames={600}
      fps={30}
      width={1920}
      height={1080}
      defaultProps={{
        tagline: "Same apps. No algorithm.",
        repoUrl: "github.com/Abdullahon2006/noScroll",
        llmsUrl: "https://raw.githubusercontent.com/Abdullahon2006/noScroll/main/llms.txt",
      }}
    />
  );
};
