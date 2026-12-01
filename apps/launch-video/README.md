# Mango Launch Video

Reproducible Remotion project for the 4K 60fps Mango ADE product launch video (`3840x2160`, `60fps`, `28.60s`, `1716` frames), compositing real Mango Desktop (`1440x900 @2x`) and Mango iOS (`390x844 @3x`) captures rendered directly from `apps/desktop`.

## Usage

```bash
cd apps/launch-video
bun install
bun run capture       # Capture fresh 2x/3x Retina Desktop & iOS frames from apps/desktop
bun run studio        # Interactive Remotion Studio preview
bun run typecheck     # TypeScript strict check
bun run build         # Verify Remotion bundle
bun run render        # Render 4K 60fps H.264 master to out/mango-launch-video.mp4
bun run render:1080p  # Render 1080p 60fps preview
```