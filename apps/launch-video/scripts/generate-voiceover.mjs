import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const LAUNCH_VIDEO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const SCRIPT_PATH = path.join(LAUNCH_VIDEO_DIR, "src/voiceover/script.json")
const MANIFEST_PATH = path.join(LAUNCH_VIDEO_DIR, "src/voiceover/manifest.json")
const AUDIO_DIR = path.join(LAUNCH_VIDEO_DIR, "public/audio")
const GCLOUD_DIR = path.join(os.homedir(), ".config/gcloud")
const TTS_URL = "https://texttospeech.googleapis.com/v1/text:synthesize"
const TOKEN_URL = "https://oauth2.googleapis.com/token"
const SAMPLE_RATE = 24000
const LOUDNESS = "I=-16:TP=-1.5:LRA=11"
const TRIM = [
  "silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.05",
  "areverse",
  "silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.12",
  "areverse",
].join(",")

function readUserCredentials(file) {
  if (!existsSync(file)) return null
  const credentials = JSON.parse(readFileSync(file, "utf8"))
  return credentials.type === "authorized_user" ? credentials : null
}

function userCredentials() {
  const explicit = process.env.GOOGLE_APPLICATION_CREDENTIALS
  if (explicit) {
    const credentials = readUserCredentials(explicit)
    if (!credentials) throw new Error(`${explicit} is not an authorized_user credential file`)
    return credentials
  }
  const legacy = path.join(GCLOUD_DIR, "legacy_credentials")
  const candidates = [
    path.join(GCLOUD_DIR, "application_default_credentials.json"),
    ...(existsSync(legacy) ? readdirSync(legacy).sort().map((name) => path.join(legacy, name, "adc.json")) : []),
  ]
  for (const file of candidates) {
    const credentials = readUserCredentials(file)
    if (credentials) return credentials
  }
  throw new Error("No Google user credentials found: run gcloud auth application-default login or set GOOGLE_APPLICATION_CREDENTIALS")
}

function quotaProject(credentials) {
  const project = process.env.GOOGLE_CLOUD_QUOTA_PROJECT ?? credentials.quota_project_id
  if (!project) throw new Error("Set GOOGLE_CLOUD_QUOTA_PROJECT to the project billed for Text-to-Speech")
  return project
}

async function accessToken(credentials) {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: credentials.client_id,
      client_secret: credentials.client_secret,
      refresh_token: credentials.refresh_token,
      grant_type: "refresh_token",
    }),
  })
  if (!response.ok) throw new Error(`Token exchange failed with HTTP ${String(response.status)}: ${await response.text()}`)
  return (await response.json()).access_token
}

async function synthesize({ token, project, script, text }) {
  const response = await fetch(TTS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "x-goog-user-project": project,
    },
    body: JSON.stringify({
      input: { text },
      voice: { languageCode: script.languageCode, name: script.voice },
      audioConfig: { audioEncoding: "LINEAR16", sampleRateHertz: SAMPLE_RATE, speakingRate: script.speakingRate },
    }),
  })
  if (!response.ok) throw new Error(`Text-to-Speech failed with HTTP ${String(response.status)}: ${await response.text()}`)
  return Buffer.from((await response.json()).audioContent, "base64")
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
  const credentials = userCredentials()
  const project = quotaProject(credentials)
  const token = await accessToken(credentials)
  const scratch = mkdtempSync(path.join(os.tmpdir(), "mango-voiceover-"))
  mkdirSync(AUDIO_DIR, { recursive: true })
  try {
    const trimmed = []
    for (const line of script.lines) {
      const raw = path.join(scratch, `${line.id}-raw.wav`)
      writeFileSync(raw, await synthesize({ token, project, script, text: line.text }))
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
    writeFileSync(MANIFEST_PATH, JSON.stringify({ voice: script.voice, model: "Chirp 3: HD", loudness: LOUDNESS, clips }, null, 2) + "\n")
    console.log(`Total narration: ${clips.reduce((sum, clip) => sum + clip.durationInSeconds, 0).toFixed(2)} s`)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
