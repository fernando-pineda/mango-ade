import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { vertex } from "./gcp.mjs"

const LAUNCH_VIDEO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const SCRIPT_PATH = path.join(LAUNCH_VIDEO_DIR, "src/voiceover/script.json")
const MANIFEST_PATH = path.join(LAUNCH_VIDEO_DIR, "src/voiceover/manifest.json")
const AUDIO_DIR = path.join(LAUNCH_VIDEO_DIR, "public/audio")
const MODEL = "gemini-3.8-flash-tts"
const SAMPLE_RATE = 24000
const LOUDNESS = "I=-16:TP=-1.5:LRA=11"
const TRIM = [
  "silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.05",
  "areverse",
  "silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.12",
  "areverse",
].join(",")

async function synthesize({ script, text }) {
  const response = await vertex("global", MODEL, "generateContent", {
    contents: [{ role: "user", parts: [{ text }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: script.voice } } },
    },
  })
  const audio = response.candidates?.[0]?.content?.parts?.find((part) => part.inlineData)?.inlineData
  if (!audio) throw new Error(`${MODEL} returned no audio for "${text}"`)
  if (audio.mimeType !== "audio/wav") throw new Error(`Unexpected audio mime type ${audio.mimeType}`)
  return Buffer.from(audio.data, "base64")
}

function ffmpegStderr(args) {
  const result = spawnSync("ffmpeg", ["-hide_banner", "-nostats", ...args], { encoding: "utf8" })
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.stderr}`)
  return result.stderr
}

function measureLoudness(input) {
  const report = ffmpegStderr(["-i", input, "-af", `loudnorm=${LOUDNESS}:print_format=json`, "-f", "null", "-"])
  return JSON.parse(report.slice(report.lastIndexOf("{"), report.lastIndexOf("}") + 1))
}

function normalize(input, output, measured) {
  const loudnorm = [
    LOUDNESS,
    `measured_I=${measured.input_i}`,
    `measured_TP=${measured.input_tp}`,
    `measured_LRA=${measured.input_lra}`,
    `measured_thresh=${measured.input_thresh}`,
    `offset=${measured.target_offset}`,
    "linear=true",
  ].join(":")
  ffmpegStderr(["-y", "-i", input, "-af", `loudnorm=${loudnorm}`, "-ar", String(SAMPLE_RATE), "-ac", "1", "-c:a", "pcm_s16le", output])
}

function duration(file) {
  const seconds = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" })
  return Number(Number(seconds.trim()).toFixed(3))
}

async function main() {
  const script = JSON.parse(readFileSync(SCRIPT_PATH, "utf8"))
  const scratch = mkdtempSync(path.join(os.tmpdir(), "mango-voiceover-"))
  mkdirSync(AUDIO_DIR, { recursive: true })
  try {
    const trimmed = []
    for (const line of script.lines) {
      const raw = path.join(scratch, `${line.id}-raw.wav`)
      writeFileSync(raw, await synthesize({ script, text: line.text }))
      const clip = path.join(scratch, `${line.id}.wav`)
      ffmpegStderr(["-y", "-i", raw, "-af", TRIM, "-c:a", "pcm_s16le", clip])
      trimmed.push(clip)
    }
    const list = path.join(scratch, "narration.txt")
    writeFileSync(list, trimmed.map((clip) => `file '${clip}'`).join("\n"))
    const narration = path.join(scratch, "narration.wav")
    ffmpegStderr(["-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", narration])
    const measured = measureLoudness(narration)
    const clips = script.lines.map((line, index) => {
      const file = `audio/vo-${line.id}.wav`
      const output = path.join(LAUNCH_VIDEO_DIR, "public", file)
      normalize(trimmed[index], output, measured)
      return { id: line.id, text: line.text, file, durationInSeconds: duration(output) }
    })
    for (const clip of clips) console.log(`${clip.id}: ${String(clip.durationInSeconds)} s`)
    writeFileSync(MANIFEST_PATH, JSON.stringify({ voice: script.voice, model: MODEL, loudness: LOUDNESS, clips }, null, 2) + "\n")
    console.log(`Total narration: ${clips.reduce((sum, clip) => sum + clip.durationInSeconds, 0).toFixed(2)} s`)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
