# Meet Mango (launch video)

Remotion project for **Meet Mango**, the Mango 2.0 product video (`1920x1080`, `30fps`, H.264 + AAC, about 53 s). Every app screen in it is a real capture of `apps/desktop` rendered by Vite with a mocked Tauri IPC; the narration is generated with Google Cloud Text-to-Speech (Chirp 3: HD).

## Workflow

```bash
cd apps/launch-video
bun install
bun run voiceover    # Narration clips + timing manifest
bun run capture      # Real Desktop (dark + light) and iOS captures
bun run render       # out/meet-mango.mp4
bun run poster       # out/meet-mango-poster.png
bun run export:web   # Landing screenshots, web MP4 and poster in apps/web/public
```

`bun run studio` opens Remotion Studio and `bun run typecheck` runs `tsc --noEmit`.

## Voiceover

`scripts/generate-voiceover.mjs` reads the lines in `src/voiceover/script.json`, synthesizes each one with the `en-US-Chirp3-HD-*` voice set there through `POST https://texttospeech.googleapis.com/v1/text:synthesize`, trims silence, measures loudness on the whole narration and applies one linear `loudnorm` pass (`I=-16:TP=-1.5:LRA=11`) to every clip. It writes `public/audio/vo-<scene>.wav` and `src/voiceover/manifest.json` with the exact `ffprobe` duration of each clip; `src/timeline.ts` sizes every scene from those durations.

Credentials are read at runtime and never written anywhere:

- `GOOGLE_APPLICATION_CREDENTIALS`, or the first `authorized_user` file among `~/.config/gcloud/application_default_credentials.json` and `~/.config/gcloud/legacy_credentials/*/adc.json` (run `gcloud auth application-default login` once).
- `GOOGLE_CLOUD_QUOTA_PROJECT`: the project billed for Text-to-Speech, sent as `x-goog-user-project`.

## Captures

`scripts/capture-real-app.mjs` renders the `apps/web` landing once (it becomes the page the agent browser shows), starts `apps/desktop` with Vite, and drives it with Playwright in Google Chrome (`channel: "chrome"`, needed for the WebCodecs H.264 decoder). The mock answers the v2.0.0 IPC (places, agents, work tasks, scheduled tasks, display stream, terminals, settings) and the script fails on any page error, console error or IPC command it does not mock.

- Desktop `1440x900 @2x`, dark and light: agent view with the floating browser, the browser dialog before and after Take control, split panes, Tasks Kanban, scheduled tasks and Settings, plus a burst of sidebar frames that replays the animated agent avatars.
- iOS `390x844 @3x`, dark and light: worker terminal, drawer, agent and Tasks.

Run `pnpm install` in `apps/desktop` and `apps/web` first. Stills are taken with reduced motion so avatars rest in their default pose.

## Export

`scripts/export-web-assets.mjs` converts the selected captures to WebP in `apps/web/public/screenshots`, encodes `apps/web/public/video/meet-mango.mp4` (H.264 High, AAC 128k, `+faststart`) and the WebP poster, and fails unless the web video is 1920x1080 H.264 `yuv420p` with AAC audio, 45 to 65 s long, 6 to 15 MB, and not silent.
