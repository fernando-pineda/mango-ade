import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { vertex } from "./gcp.mjs"

const LAUNCH_VIDEO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const OUTPUT = path.join(LAUNCH_VIDEO_DIR, "public/audio/music-bed.mp3")
const MODEL = "lyria-002"
const PROMPT =
  "Instrumental modern warm electronic minimal underscore for a software product launch, clean steady pulse around 110 BPM, subtle Rhodes and soft synth pads, gentle plucks, uplifting and confident, light soft percussion that never overpowers speech, no vocals"
const NEGATIVE_PROMPT = "vocals, singing, speech, harsh distortion, aggressive bass"
const SEEDS = [11, 12]
const CROSSFADE_SECONDS = 4
const LOUDNESS = "I=-20:TP=-2:LRA=7"

function ffmpeg(args) {
  const result = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-y", ...args], { encoding: "utf8" })
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.stderr}`)
}

async function generateTake(seed) {
  const response = await vertex("us-central1", MODEL, "predict", {
    instances: [{ prompt: PROMPT, negative_prompt: NEGATIVE_PROMPT, seed }],
    parameters: {},
  })
  const audio = response.predictions?.[0]?.bytesBase64Encoded
  if (!audio) throw new Error(`${MODEL} returned no audio for seed ${String(seed)}`)
  return Buffer.from(audio, "base64")
}

async function main() {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "mango-music-"))
  mkdirSync(path.dirname(OUTPUT), { recursive: true })
  try {
    const takes = []
    for (const seed of SEEDS) {
      const take = path.join(scratch, `take-${String(seed)}.wav`)
      writeFileSync(take, await generateTake(seed))
      takes.push(take)
    }
    ffmpeg([
      ...takes.flatMap((take) => ["-i", take]),
      "-filter_complex",
      `[0:a][1:a]acrossfade=d=${String(CROSSFADE_SECONDS)}:c1=tri:c2=tri,loudnorm=${LOUDNESS}`,
      "-ar", "48000", "-ac", "2", "-c:a", "libmp3lame", "-b:a", "192k",
      OUTPUT,
    ])
    console.log(`Wrote ${path.relative(LAUNCH_VIDEO_DIR, OUTPUT)} from ${MODEL} seeds ${SEEDS.join(", ")}`)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
