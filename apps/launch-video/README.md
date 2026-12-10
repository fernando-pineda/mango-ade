# Meet Mango (launch video)

Remotion project for **Meet Mango**, the Mango 2.0 product video (`1920x1080`, `30fps`, H.264 + AAC, about 55 s). Every app screen in it is a real capture of `apps/desktop` rendered by Vite with a mocked Tauri IPC; the narration is a female voice from Gemini TTS (`gemini-3.8-flash-tts`) and the background music is generated with Lyria (`lyria-002`), both on Vertex AI.

## Workflow

```bash
cd apps/launch-video
bun install
bun run voiceover    # Narration clips + timing manifest
bun run music        # Background music bed
bun run capture      # Real Desktop (dark + light) and iOS captures
bun run render       # out/meet-mango.mp4
bun run poster       # out/meet-mango-poster.png
bun run export:web   # Landing screenshots, web MP4 and poster in apps/web/public
```

`bun run studio` opens Remotion Studio and `bun run typecheck` runs `tsc --noEmit`.

## Voiceover

`scripts/generate-voiceover.mjs` reads the lines in `src/voiceover/script.json` and synthesizes each one with the prebuilt voice set there (`Aoede`) through `gemini-3.8-flash-tts` (`location: global`, `:generateContent`, `responseModalities: ["AUDIO"]`). The prompt is the spoken text only: style instructions would be read aloud and `systemInstruction` is rejected. The script trims silence, measures loudness on the whole narration and applies one linear `loudnorm` pass (`I=-16:TP=-1.5:LRA=11`) to every clip. It writes `public/audio/vo-<scene>.wav` and `src/voiceover/manifest.json` with the exact `ffprobe` duration of each clip; `src/timeline.ts` sizes every scene from those durations.

## Music

`scripts/generate-music.mjs` generates two instrumental takes with `lyria-002` (`location: us-central1`, `:predict`, 48 kHz stereo, about 33 s each), joins them with a 4 s crossfade and normalizes the result to `I=-20` LUFS in `public/audio/music-bed.mp3`. `src/timeline.ts` (`musicVolume`) fades the bed in over the first 1.6 s, ducks it under every narration clip, lets it swell slightly between clips and fades it out after the outro line, so the voice stays at about -16 LUFS with the music 6 to 10 dB below it.

## Credentials

Both scripts call Vertex AI with a service account key read at runtime and never written anywhere: `GOOGLE_APPLICATION_CREDENTIALS`, or the `DEFAULT_KEY` file in `scripts/gcp.mjs` when unset. The key's `project_id` is the project billed for the calls and needs `roles/aiplatform.user`.

## Captures

`scripts/capture-real-app.mjs` renders the `apps/web` landing once (it becomes the page the agent browser shows), starts `apps/desktop` with Vite, and drives it with Playwright in Google Chrome (`channel: "chrome"`, needed for the WebCodecs H.264 decoder). The mock answers the v2.0.0 IPC (places, agents, work tasks, scheduled tasks, display stream, terminals, settings) and the script fails on any page error, console error or IPC command it does not mock.

- Desktop `1440x900 @2x`, dark and light: agent view with the floating browser, the browser dialog before and after Take control, split panes, Tasks Kanban, scheduled tasks and Settings, plus a burst of sidebar frames that replays the animated agent avatars.
- iOS `390x844 @3x`, dark and light: worker terminal, drawer, agent and Tasks.

Run `pnpm install` in `apps/desktop` and `apps/web` first. Stills are taken with reduced motion so avatars rest in their default pose.

## Export

`scripts/export-web-assets.mjs` converts the selected captures to WebP in `apps/web/public/screenshots`, encodes `apps/web/public/video/meet-mango.mp4` (H.264 High, AAC 128k, `+faststart`) and the WebP poster, and fails unless the web video is 1920x1080 H.264 `yuv420p` with AAC audio, 45 to 65 s long, 6 to 15 MB, and not silent.
