import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const LAUNCH_VIDEO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const WEB_PUBLIC = path.resolve(LAUNCH_VIDEO_DIR, "../web/public")
const CAPTURES = path.join(LAUNCH_VIDEO_DIR, "public/captures")
const MASTER = path.join(LAUNCH_VIDEO_DIR, "out/meet-mango.mp4")
const POSTER_PNG = path.join(LAUNCH_VIDEO_DIR, "out/meet-mango-poster.png")
const VIDEO = path.join(WEB_PUBLIC, "video/meet-mango.mp4")
const POSTER = path.join(WEB_PUBLIC, "video/meet-mango-poster.webp")
const SCREENSHOTS = path.join(WEB_PUBLIC, "screenshots")

const WEB_SHOTS = [
  ["desktop/agent-dark.png", "desktop-agent-dark.webp"],
  ["desktop/split-dark.png", "desktop-split-dark.webp"],
  ["desktop/tasks-dark.png", "desktop-tasks-dark.webp"],
  ["desktop/browser-dark.png", "desktop-browser-dark.webp"],
  ["desktop/agent-light.png", "desktop-agent-light.webp"],
  ["desktop/split-light.png", "desktop-split-light.webp"],
  ["desktop/tasks-light.png", "desktop-tasks-light.webp"],
  ["desktop/settings-light.png", "desktop-settings-light.webp"],
  ["mobile/terminal-dark.png", "ios-terminal-dark.webp"],
  ["mobile/tasks-dark.png", "ios-tasks-dark.webp"],
  ["mobile/drawer-dark.png", "ios-drawer-dark.webp"],
  ["mobile/agent-dark.png", "ios-agent-dark.webp"],
  ["mobile/tasks-light.png", "ios-tasks-light.webp"],
]

const LIMITS = { minSeconds: 45, maxSeconds: 65, minBytes: 6_000_000, maxBytes: 15_000_000, minMeanDb: -40 }

function ffmpeg(args) {
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit" })
}

function webp(input, output, quality) {
  ffmpeg(["-i", input, "-c:v", "libwebp", "-quality", String(quality), "-compression_level", "6", output])
}

function probe(file) {
  const report = JSON.parse(
    execFileSync("ffprobe", ["-v", "error", "-show_format", "-show_streams", "-of", "json", file], { encoding: "utf8" }),
  )
  const video = report.streams.find((stream) => stream.codec_type === "video")
  const audio = report.streams.find((stream) => stream.codec_type === "audio")
  return { report, video, audio, seconds: Number(report.format.duration), bytes: statSync(file).size }
}

function meanVolume(file) {
  const result = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-map", "0:a", "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" })
  const match = /mean_volume: (-?[\d.]+) dB/.exec(result.stderr)
  if (!match) throw new Error("No audio level reported for " + file)
  return Number(match[1])
}

function assertVideo(file) {
  const { video, audio, seconds, bytes } = probe(file)
  const problems = []
  if (video?.codec_name !== "h264" || video.pix_fmt !== "yuv420p") problems.push("video is not H.264 yuv420p")
  if (video?.width !== 1920 || video.height !== 1080) problems.push("video is not 1920x1080")
  if (audio?.codec_name !== "aac") problems.push("audio is not AAC")
  if (seconds < LIMITS.minSeconds || seconds > LIMITS.maxSeconds) problems.push("duration " + seconds.toFixed(2) + " s is outside 45-65 s")
  if (bytes < LIMITS.minBytes || bytes > LIMITS.maxBytes) problems.push("size " + String(bytes) + " bytes is outside 6-15 MB")
  const mean = meanVolume(file)
  if (mean < LIMITS.minMeanDb) problems.push("audio mean volume " + String(mean) + " dB looks silent")
  if (problems.length > 0) throw new Error(file + ": " + problems.join("; "))
  console.log(
    path.basename(file) + ": " + seconds.toFixed(2) + " s, " + (bytes / 1e6).toFixed(2) + " MB, " +
      video.codec_name + " " + video.profile + " " + String(video.width) + "x" + String(video.height) + " " + video.r_frame_rate +
      ", " + audio.codec_name + " " + audio.sample_rate + " Hz, mean " + String(mean) + " dB",
  )
}

function main() {
  const missing = [...WEB_SHOTS.map(([source]) => path.join(CAPTURES, source)), MASTER, POSTER_PNG].filter((file) => !existsSync(file))
  if (missing.length > 0) throw new Error("Missing inputs, run capture, render and poster first: " + missing.join(", "))
  rmSync(SCREENSHOTS, { recursive: true, force: true })
  mkdirSync(SCREENSHOTS, { recursive: true })
  for (const [source, target] of WEB_SHOTS) webp(path.join(CAPTURES, source), path.join(SCREENSHOTS, target), 82)

  mkdirSync(path.dirname(VIDEO), { recursive: true })
  ffmpeg([
    "-i", MASTER,
    "-c:v", "libx264", "-preset", "slow", "-profile:v", "high", "-pix_fmt", "yuv420p",
    "-crf", "21", "-maxrate", "3000k", "-bufsize", "6000k",
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000",
    "-movflags", "+faststart",
    VIDEO,
  ])
  assertVideo(VIDEO)
  webp(POSTER_PNG, POSTER, 86)
  console.log("Exported " + String(WEB_SHOTS.length) + " screenshots, " + path.relative(LAUNCH_VIDEO_DIR, VIDEO) + " and its poster")
}

main()
