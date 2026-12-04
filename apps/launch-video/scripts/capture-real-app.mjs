import { execFileSync, spawn } from "node:child_process"
import { createRequire } from "node:module"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const LAUNCH_VIDEO_DIR = path.resolve(SCRIPT_DIR, "..")
const REPO_ROOT = path.resolve(LAUNCH_VIDEO_DIR, "../..")
const DESKTOP_DIR = path.join(REPO_ROOT, "apps/desktop")
const PUBLIC_CAPTURES_DIR = path.join(LAUNCH_VIDEO_DIR, "public/captures")
const DESKTOP_OUT_DIR = path.join(PUBLIC_CAPTURES_DIR, "desktop")
const MOBILE_OUT_DIR = path.join(PUBLIC_CAPTURES_DIR, "mobile")
const MANIFEST_PATH = path.join(LAUNCH_VIDEO_DIR, "src/captures/manifest.json")

const BOT_PROMPT = "Spin up api-worker and ui-worker on VPS, run checks"
const TYPING_STEPS = 10

function loadPlaywright() {
  const require = createRequire(import.meta.url)
  const candidates = [
    "/opt/homebrew/lib/node_modules/playwright",
    "/usr/local/lib/node_modules/playwright",
    "playwright",
  ]
  for (const candidate of candidates) {
    try {
      return require(candidate)
    } catch {
      continue
    }
  }
  throw new Error("Playwright not found in global Homebrew or local node_modules")
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      server.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
}

async function waitForServer(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      // retry until Vite is listening
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Timed out waiting for Vite server at ${url}`)
}

async function renderBrowserPreviewH264(browser) {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "mango-preview-"))
  const pngPath = path.join(tmpDir, "preview.png")
  const h264Path = path.join(tmpDir, "preview.h264")
  const page = await browser.newPage({
    viewport: { width: 1152, height: 792 },
    deviceScaleFactor: 2,
  })
  try {
    await page.setContent(`<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1152px; height: 792px; overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "SF Pro Display", sans-serif;
    background: radial-gradient(circle at 20% 0%, #23201b 0%, #131316 48%, #0e0e11 100%);
    color: #f4f4f6;
    display: flex; flex-direction: column;
  }
  .topbar {
    height: 58px; padding: 0 32px;
    border-bottom: 1px solid rgba(255,255,255,0.08);
    display: flex; align-items: center; justify-content: space-between;
    background: rgba(18,18,21,0.8);
  }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 600; font-size: 16px; letter-spacing: -0.02em; }
  .pill { width: 10px; height: 10px; border-radius: 99px; background: #f5b041; box-shadow: 0 0 12px rgba(245,176,65,0.7); }
  .nav { display: flex; gap: 24px; color: #9a9aa4; font-size: 13px; font-weight: 500; }
  .nav span.active { color: #f4f4f6; }
  .badge {
    padding: 5px 12px; border-radius: 999px; font-size: 12px; font-weight: 600;
    background: rgba(52, 211, 153, 0.14); color: #34d399; border: 1px solid rgba(52,211,153,0.3);
  }
  .main { padding: 34px 36px; display: flex; flex-direction: column; gap: 24px; flex: 1; }
  .hero { display: flex; align-items: flex-end; justify-content: space-between; }
  .eyebrow { color: #f5b041; font-size: 12px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; margin-bottom: 8px; }
  h1 { font-size: 32px; font-weight: 650; letter-spacing: -0.03em; margin-bottom: 6px; }
  .sub { color: #9a9aa4; font-size: 14px; }
  .cta {
    padding: 10px 18px; border-radius: 10px; background: #f5b041; color: #161618;
    font-weight: 600; font-size: 13px; box-shadow: 0 8px 24px rgba(245,176,65,0.22);
  }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; }
  .card {
    background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08);
    border-radius: 14px; padding: 18px 20px;
  }
  .card .k { font-size: 12px; color: #8c8c96; margin-bottom: 8px; }
  .card .v { font-size: 26px; font-weight: 650; letter-spacing: -0.03em; }
  .card .d { margin-top: 6px; font-size: 12px; color: #34d399; }
  .cols { display: grid; grid-template-columns: 1.55fr 1fr; gap: 18px; flex: 1; }
  .panel {
    background: rgba(255,255,255,0.025); border: 1px solid rgba(255,255,255,0.08);
    border-radius: 14px; padding: 20px 22px; display: flex; flex-direction: column; gap: 14px;
  }
  .panel-title { font-size: 14px; font-weight: 600; display: flex; justify-content: space-between; align-items: center; }
  .panel-title span.dim { color: #8c8c96; font-weight: 500; font-size: 12px; }
  .row {
    display: flex; align-items: center; justify-content: space-between;
    padding: 12px 14px; border-radius: 10px; background: rgba(255,255,255,0.03);
    border: 1px solid rgba(255,255,255,0.05); font-size: 13px;
  }
  .row-l { display: flex; align-items: center; gap: 10px; }
  .dot { width: 8px; height: 8px; border-radius: 99px; background: #34d399; }
  .dot.amber { background: #f5b041; }
  .mono { font-family: "SF Mono", Menlo, monospace; font-size: 12px; color: #b5b5bf; }
  .bars { display: flex; align-items: flex-end; gap: 8px; height: 148px; padding-top: 12px; }
  .bar { flex: 1; border-radius: 6px 6px 2px 2px; background: linear-gradient(180deg, #f5b041 0%, rgba(245,176,65,0.22) 100%); }
  .bar.soft { background: linear-gradient(180deg, rgba(255,255,255,0.28) 0%, rgba(255,255,255,0.06) 100%); }
  .log { font-family: "SF Mono", Menlo, monospace; font-size: 12px; line-height: 1.75; color: #b8b8c2; }
  .log .ok { color: #34d399; }
  .log .acc { color: #f5b041; }
</style>
</head>
<body>
  <div class="topbar">
    <div class="brand"><div class="pill"></div>Mango Release Console</div>
    <div class="nav">
      <span class="active">Releases</span>
      <span>Workers</span>
      <span>TestFlight</span>
      <span>Telemetry</span>
    </div>
    <div class="badge">v1.0.0 · All 128 Checks Passing</div>
  </div>
  <div class="main">
    <div class="hero">
      <div>
        <div class="eyebrow">Production Preview · localhost:3000/releases</div>
        <h1>Mango Desktop &amp; iOS v1.0.0</h1>
        <div class="sub">Zero-copy H.264 browser preview streaming live over Tailscale QUIC from VPS</div>
      </div>
      <div class="cta">Publish Release</div>
    </div>
    <div class="grid">
      <div class="card"><div class="k">Rust Workspace</div><div class="v">128 / 128</div><div class="d">0 clippy warnings</div></div>
      <div class="card"><div class="k">Desktop Bundle</div><div class="v">18.4 MB</div><div class="d">macOS arm64 signed</div></div>
      <div class="card"><div class="k">iOS TestFlight</div><div class="v">Build 67</div><div class="d">Ready for review</div></div>
      <div class="card"><div class="k">QUIC Latency</div><div class="v">0.4 ms</div><div class="d">60 fps H.264 stream</div></div>
    </div>
    <div class="cols">
      <div class="panel">
        <div class="panel-title">Verification Pipeline <span class="dim">vps · feat/v1-release</span></div>
        <div class="row"><div class="row-l"><div class="dot"></div><span>cargo test --workspace</span></div><span class="mono">2.1s · 128 passed</span></div>
        <div class="row"><div class="row-l"><div class="dot"></div><span>pnpm --dir apps/desktop check</span></div><span class="mono">1.4s · clean</span></div>
        <div class="row"><div class="row-l"><div class="dot"></div><span>xcrun altool --upload-app (TestFlight)</span></div><span class="mono">42.8s · uploaded</span></div>
        <div class="row"><div class="row-l"><div class="dot amber"></div><span>Visual preview inspection</span></div><span class="mono">live · interactive</span></div>
      </div>
      <div class="panel">
        <div class="panel-title">Frame Budget <span class="dim">60 fps target</span></div>
        <div class="bars">
          <div class="bar soft" style="height:42%"></div>
          <div class="bar soft" style="height:56%"></div>
          <div class="bar soft" style="height:48%"></div>
          <div class="bar soft" style="height:64%"></div>
          <div class="bar" style="height:82%"></div>
          <div class="bar" style="height:76%"></div>
          <div class="bar" style="height:91%"></div>
          <div class="bar" style="height:88%"></div>
          <div class="bar" style="height:95%"></div>
          <div class="bar" style="height:92%"></div>
        </div>
        <div class="log">
          <div><span class="ok">✓</span> display_watch attached · 2304×1584</div>
          <div><span class="acc">▸</span> ready for direct pointer &amp; keyboard control</div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`)
    await page.screenshot({ path: pngPath })
    execFileSync("ffmpeg", [
      "-y",
      "-f",
      "image2",
      "-i",
      pngPath,
      "-vf",
      "scale=1920:1320",
      "-c:v",
      "libx264",
      "-profile:v",
      "baseline",
      "-level",
      "4.1",
      "-pix_fmt",
      "yuv420p",
      "-crf",
      "10",
      "-frames:v",
      "1",
      "-bsf:v",
      "h264_mp4toannexb",
      "-f",
      "h264",
      h264Path,
    ], { stdio: "pipe" })
    return Array.from(readFileSync(h264Path))
  } finally {
    await page.close()
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

function buildTerminalSnapshots() {
  const esc = "\x1b"
  const bold = `${esc}[1m`
  const dim = `${esc}[2m`
  const reset = `${esc}[0m`
  const cyan = `${esc}[38;2;56;189;248m`
  const green = `${esc}[38;2;52;211;153m`
  const amber = `${esc}[38;2;245;176;65m`
  const violet = `${esc}[38;2;167;139;250m`
  const white = `${esc}[38;2;237;237;239m`

  const releaseV1 = [
    `${cyan}vps${reset} ${dim}~/mango-ade${reset} ${amber}feat/v1-release${reset}`,
    `${bold}${white}❯${reset} ./scripts/check && mango browser :3000`,
    "",
    `${green}✓${reset} cargo fmt --all --check  ${dim}0.3s${reset}`,
    `${green}✓${reset} cargo clippy --workspace --locked -D warnings  ${dim}4.1s${reset}`,
    `${green}✓${reset} cargo test --workspace ${dim}(128 passed, 0 failed)${reset}  ${dim}2.1s${reset}`,
    `${green}✓${reset} pnpm --dir apps/desktop check  ${dim}1.4s${reset}`,
    "",
    `${amber}▸${reset} Preview server live at ${cyan}http://localhost:3000/releases${reset}`,
    `${dim}  Zero-copy H.264 display stream attached (60fps · 0.4ms QUIC)${reset}`,
    `${dim}  Waiting for visual inspection in Browser tab${reset}`,
    "",
    `${bold}${white}❯${reset} mango notify "Ready to inspect"`,
    `${green}✓${reset} Delivered to Mac & iPhone via Tailscale`,
    "",
    `${cyan}vps${reset} ${dim}~/mango-ade${reset} ${amber}feat/v1-release${reset}`,
    `${bold}${white}❯${reset} `,
  ].join("\r\n")

  const launchVideo = [
    `${violet}mac${reset} ${dim}~/Documents/mango-ade${reset} ${amber}feat/launch-video${reset}`,
    `${bold}${white}❯${reset} mango status working "Orchestrating v1.0 release pipeline"`,
    "",
    `${green}✓${reset} Connected to local (Mac) and host (VPS) via Tailscale QUIC`,
    `${green}✓${reset} 4 agents active across 2 machines · 2 bots ready`,
    `${green}✓${reset} Display stream attached · 0.4ms box-to-screen latency`,
    "",
    `${bold}${white}❯${reset} mango tree --all`,
    `${dim}  ID   NAME            PLACE   STATE     ACTIVITY${reset}`,
    `  101  ${white}release-v1${reset}      vps     ${amber}working${reset}   Preview live on :3000`,
    `  ├─102 ${white}api-tests${reset}      vps     ${amber}working${reset}   Running QUIC suite`,
    `  └─103 ${white}ios-build${reset}      vps     ${green}done${reset}      TestFlight build 67`,
    `  104  ${white}auth-refactor${reset}   vps     ${amber}waiting${reset}   14 checks passed`,
    `  201  ${white}launch-video${reset}    mac     ${amber}working${reset}   Capturing 4K 60fps`,
    `  202  ${white}docs-sync${reset}       mac     ${green}done${reset}      README updated`,
    "",
    `${violet}mac${reset} ${dim}~/Documents/mango-ade${reset} ${amber}feat/launch-video${reset}`,
    `${bold}${white}❯${reset} `,
  ].join("\r\n")

  const authRefactor = [
    `${cyan}vps${reset} ${dim}~/mango-ade${reset} ${amber}feat/auth-refactor${reset}`,
    `${bold}${white}❯${reset} git diff --stat develop`,
    `  crates/mango-transport/src/auth.rs   | 48 ${green}+++++++++++${reset}`,
    `  crates/mango-daemon/src/session.rs   | 22 ${green}+++++${reset}`,
    `  crates/mango-daemon/src/protocol.rs  | 16 ${green}++++${reset}`,
    "",
    `${green}✓${reset} 14/14 integration checks passed  ${dim}1.8s${reset}`,
    `${green}✓${reset} Zero clippy warnings · zero regressions`,
    "",
    `${amber}?${reset} Ready to open pull request against develop? ${dim}[Y/n]${reset} `,
  ].join("\r\n")

  const apiWorker = [
    `${cyan}vps${reset} ${dim}~/mango-ade${reset} ${amber}feat/v1-release${reset}`,
    `${bold}${white}❯${reset} ${dim}# Spawned by Shipper bot · isolated worktree${reset}`,
    `${bold}${white}❯${reset} cargo test -p mango-transport -p mango-daemon --locked`,
    "",
    `${dim}   Compiling mango-transport v1.0.0 (/home/dev/wt-api-worker)${reset}`,
    `${dim}    Finished test profile [unoptimized + debuginfo] in 1.12s${reset}`,
    `${green}✓${reset} test auth::tailscale_handshake ... ok`,
    `${green}✓${reset} test quic::mux_stream_backpressure ... ok`,
    `${green}✓${reset} test session::pty_resize_roundtrip ... ok`,
    `${green}✓${reset} test display::h264_keyframe_sync ... ok`,
    "",
    `${green}test result: ok. 74 passed; 0 failed; 0 ignored${reset}`,
    `${amber}▸${reset} Reporting completion to Shipper & ui-worker...`,
  ].join("\r\n")

  const mobileReleaseV1 = [
    `${cyan}vps${reset} ${dim}~/mango-ade${reset} ${amber}v1-release${reset}`,
    `${bold}${white}❯${reset} ./scripts/check`,
    `${green}✓${reset} cargo fmt --check  ${dim}0.3s${reset}`,
    `${green}✓${reset} cargo clippy       ${dim}4.1s${reset}`,
    `${green}✓${reset} 128 tests passed   ${dim}2.1s${reset}`,
    `${green}✓${reset} desktop check      ${dim}1.4s${reset}`,
    `${green}✓${reset} TestFlight #67     ${dim}ready${reset}`,
    "",
    `${amber}▸${reset} Preview live :3000`,
    `${dim}  Watching 2 child workers${reset}`,
    `  ├─ api-tests  ${amber}working${reset}`,
    `  └─ ios-build  ${green}done${reset}`,
    "",
    `${bold}${white}❯${reset} `,
  ].join("\r\n")

  const mobileAuthRefactor = [
    `${cyan}vps${reset} ${dim}~/mango-ade${reset} ${amber}auth${reset}`,
    `${bold}${white}❯${reset} git diff --stat develop`,
    ` transport/auth.rs | 48 ${green}++++${reset}`,
    ` daemon/session.rs | 22 ${green}++${reset}`,
    "",
    `${green}✓${reset} 14/14 checks passed`,
    `${green}✓${reset} 0 clippy warnings`,
    "",
    `${amber}?${reset} Open PR to develop?`,
    `${dim}  Reply below or tap Y${reset}`,
    `${bold}${white}❯${reset} `,
  ].join("\r\n")

  return {
    desktop: {
      "host:101": releaseV1,
      "host:102": apiWorker,
      "host:103": releaseV1,
      "host:104": authRefactor,
      "host:105": apiWorker,
      "host:106": apiWorker,
      "local:201": launchVideo,
      "local:202": launchVideo,
    },
    mobile: {
      "host:101": mobileReleaseV1,
      "host:102": apiWorker,
      "host:103": mobileReleaseV1,
      "host:104": mobileAuthRefactor,
    },
  }
}

function buildInitScript(config) {
  return `(() => {
    const cfg = ${JSON.stringify(config)};
    if (cfg.mode === "desktop") {
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(type, ...rest) {
        if (type === "webgl2" || type === "webgl") return null;
        return origGetContext.call(this, type, ...rest);
      };
    }
    const encoder = new TextEncoder();
    const callbacks = new Map();
    const eventListeners = new Map();
    let nextCbId = 1;
    let nextEventId = 1;
    let nextAttachmentId = 1;
    let nextViewerId = 1;

    const now = Date.now();
    const basePlaces = [
      {
        place: "host",
        label: "vps",
        status: { kind: "connected", daemonVersion: "1.0.0", display: true },
        sessions: [
          {
            id: 101,
            parent: null,
            name: "release-v1",
            cwd: "/home/dev/mango-ade",
            state: "working",
            statusText: "Preview live on :3000",
            lastActivityMs: now - 45_000,
            program: "claude",
            running: true,
          },
          {
            id: 102,
            parent: 101,
            name: "api-tests",
            cwd: "/home/dev/mango-ade",
            state: "working",
            statusText: "Running QUIC suite",
            lastActivityMs: now - 18_000,
            program: "claude",
            running: true,
          },
          {
            id: 103,
            parent: 101,
            name: "ios-build",
            cwd: "/home/dev/mango-ade",
            state: "done",
            statusText: "TestFlight build 67 ready",
            lastActivityMs: now - 120_000,
            program: "agy",
            running: true,
          },
          {
            id: 104,
            parent: null,
            name: "auth-refactor",
            cwd: "/home/dev/mango-ade",
            state: "waiting",
            statusText: "14 checks passed, ready",
            lastActivityMs: now - 240_000,
            program: "cursor",
            running: true,
          },
        ],
      },
      {
        place: "local",
        label: "mac",
        status: { kind: "connected", daemonVersion: "1.0.0", display: false },
        sessions: [
          {
            id: 201,
            parent: null,
            name: "launch-video",
            cwd: "/Users/fernando/Documents/mango-ade",
            state: "working",
            statusText: "Rendering 4K 60fps",
            lastActivityMs: now - 12_000,
            program: "agy",
            running: true,
          },
          {
            id: 202,
            parent: null,
            name: "docs-sync",
            cwd: "/Users/fernando/Documents/mango-ade",
            state: "done",
            statusText: "README synced",
            lastActivityMs: now - 420_000,
            program: "opencode",
            running: true,
          },
        ],
      },
    ];

    let places = structuredClone(basePlaces);

    const bots = [
      {
        bot: {
          id: 1,
          spec: {
            name: "Shipper",
            avatar: { shape: "blob", color: "#ff6a1a" },
            provider: "claude",
            model: "claude-opus-4-6",
            effort: "high",
            soul: "Release orchestrator across Mac and VPS.",
            instructions: "Coordinate workers and verify checks before shipping.",
          },
        },
        replying: false,
      },
      {
        bot: {
          id: 2,
          spec: {
            name: "Reviewer",
            avatar: { shape: "cloud", color: "#38bdf8" },
            provider: "agy",
            model: "gemini-3-pro",
            effort: "medium",
            soul: "Code reviewer and QA verifier.",
            instructions: "Audit diffs and report regressions concisely.",
          },
        },
        replying: false,
      },
    ];

    const providers = [
      {
        id: "claude",
        label: "Claude Code",
        restricted: false,
        status: { state: "ready" },
        efforts: [
          { id: "low", name: "Low" },
          { id: "medium", name: "Medium" },
          { id: "high", name: "High" },
        ],
      },
      {
        id: "agy",
        label: "Antigravity",
        restricted: false,
        status: { state: "ready" },
        efforts: [
          { id: "medium", name: "Medium" },
          { id: "high", name: "High" },
        ],
      },
    ];

    const botHistoryMap = {
      "host:1": cfg.mode === "mobile"
        ? {
            messages: [
              {
                role: "user",
                parts: [{ type: "text", text: "Status on the VPS release workers?" }],
                sentAtMs: now - 90_000,
              },
              {
                role: "assistant",
                parts: [
                  {
                    type: "tool",
                    call: 1,
                    action: { name: "agents" },
                    outcome: { type: "text", text: "release-v1 (working), api-tests (working), ios-build (done)" },
                  },
                  {
                    type: "tool",
                    call: 2,
                    action: { name: "read_agent", agent: 101, lines: 24 },
                    outcome: { type: "text", text: "128/128 cargo tests passed · desktop check clean" },
                  },
                  {
                    type: "text",
                    text: "Both release workers are green on VPS.\\n\\n- **api-tests**: 74/74 QUIC & transport checks passing\\n- **ios-build**: TestFlight build 67 uploaded and ready\\n\\nOpen \`release-v1\` to inspect the live preview on \`:3000\`.",
                  },
                ],
                sentAtMs: now - 65_000,
              },
            ],
            replying: null,
          }
        : {
            messages: [
              {
                role: "user",
                parts: [{ type: "text", text: "Is the VPS ready for the v1.0.0 release verification?" }],
                sentAtMs: now - 300_000,
              },
              {
                role: "assistant",
                parts: [
                  {
                    type: "tool",
                    call: 1,
                    action: { name: "agents" },
                    outcome: { type: "text", text: "4 sessions online on vps · 2 sessions online on mac" },
                  },
                  {
                    type: "text",
                    text: "VPS is online and healthy (34% CPU, 52% RAM). \`release-v1\` has the preview live on \`localhost:3000\`. Ready to spin up additional workers whenever you are.",
                  },
                ],
                sentAtMs: now - 280_000,
              },
            ],
            replying: null,
          },
      "host:2": { messages: [], replying: null },
    };

    const channelState = new Map();
    let activeBotStream = null;

    function sendChannel(channelRef, message) {
      let id = null;
      if (typeof channelRef === "string" && channelRef.startsWith("__CHANNEL__:")) {
        id = Number(channelRef.slice("__CHANNEL__:".length));
      } else if (channelRef && typeof channelRef.id === "number") {
        id = channelRef.id;
      }
      if (id === null) return;
      const cb = callbacks.get(id);
      if (!cb) return;
      const index = channelState.get(id) ?? 0;
      channelState.set(id, index + 1);
      cb({ index, message });
    }

    function endChannel(channelRef) {
      let id = null;
      if (typeof channelRef === "string" && channelRef.startsWith("__CHANNEL__:")) {
        id = Number(channelRef.slice("__CHANNEL__:".length));
      } else if (channelRef && typeof channelRef.id === "number") {
        id = channelRef.id;
      }
      if (id === null) return;
      const cb = callbacks.get(id);
      if (!cb) return;
      const index = channelState.get(id) ?? 0;
      channelState.set(id, index + 1);
      cb({ index, end: true });
    }

    function emitEvent(eventName, payload) {
      const list = eventListeners.get(eventName);
      if (!list) return;
      for (const entry of list) {
        const cb = callbacks.get(entry.handler);
        if (cb) cb({ event: eventName, id: entry.eventId, payload });
      }
    }

    function packFrame(tag, payloadBytes) {
      const out = new Uint8Array(1 + payloadBytes.length);
      out[0] = tag;
      out.set(payloadBytes, 1);
      return out.buffer;
    }

    function packDisplayPage(title, url) {
      const titleBytes = encoder.encode(title);
      const urlBytes = url ? encoder.encode(url) : new Uint8Array(0);
      const buf = new Uint8Array(4 + titleBytes.length + 1 + urlBytes.length);
      const view = new DataView(buf.buffer);
      view.setUint32(0, titleBytes.length, false);
      buf.set(titleBytes, 4);
      buf[4 + titleBytes.length] = url ? 1 : 0;
      if (url) buf.set(urlBytes, 5 + titleBytes.length);
      return packFrame(6, buf);
    }

    window.__MANGO_CAPTURE__ = {
      spawnWorkers() {
        const host = places.find((p) => p.place === "host");
        if (!host) return;
        const ts = Date.now();
        if (!host.sessions.some((s) => s.id === 105)) {
          host.sessions.splice(2, 0,
            {
              id: 105,
              parent: 101,
              name: "api-worker",
              cwd: "/home/dev/wt-api-worker",
              state: "working",
              statusText: "74/74 transport tests ok",
              lastActivityMs: ts,
              program: "claude",
              running: true,
            },
            {
              id: 106,
              parent: 101,
              name: "ui-worker",
              cwd: "/home/dev/wt-ui-worker",
              state: "working",
              statusText: "Desktop bundle verified",
              lastActivityMs: ts,
              program: "agy",
              running: true,
            },
          );
          emitEvent("place", structuredClone(host));
        }
      },
      advanceBotStream(step) {
        if (!activeBotStream) return false;
        activeBotStream(step);
        return true;
      },
    };

    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener(event, eventId) {
        const list = eventListeners.get(event);
        if (!list) return;
        eventListeners.set(event, list.filter((item) => item.eventId !== eventId));
      },
    };

    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { label: "main", windowLabel: "main" },
      },
      transformCallback(callback, once = false) {
        const id = nextCbId++;
        callbacks.set(id, (arg) => {
          if (once) callbacks.delete(id);
          return callback(arg);
        });
        return id;
      },
      unregisterCallback(id) {
        callbacks.delete(id);
        channelState.delete(id);
      },
      convertFileSrc(filePath, protocol = "asset") {
        return protocol + "://localhost/" + encodeURIComponent(filePath);
      },
      async invoke(cmd, args = {}) {
        switch (cmd) {
          case "plugin:event|listen": {
            const eventId = nextEventId++;
            const list = eventListeners.get(args.event) ?? [];
            list.push({ eventId, handler: args.handler });
            eventListeners.set(args.event, list);
            return eventId;
          }
          case "plugin:event|unlisten":
            return null;
          case "plugin:window|is_fullscreen":
            return false;
          case "plugin:window|is_focused":
            return true;
          case "plugin:window|internal_on_resized":
          case "plugin:window|internal_on_focus_changed":
          case "plugin:window|show":
          case "plugin:window|unminimize":
          case "plugin:window|set_focus":
          case "plugin:notification|register_action_types":
          case "plugin:notification|register_listener":
          case "plugin:notification|registerListener":
          case "plugin:notification|notify":
            return null;
          case "plugin:notification|is_permission_granted":
            return true;

          case "places":
            return structuredClone(places);
          case "zoom_level":
          case "zoom":
            return 100;
          case "settings":
            return {
              host: { address: "vps.tailnet.ts.net:7420", name: "vps" },
              hostError: null,
              skillFolders: [],
              appVersion: "1.0.0",
              protocolVersion: 7,
            };
          case "host_stats":
            if (args.place === "host") {
              return { cpuPercent: 34, cores: 8, ramPercent: 52, diskPercent: 41 };
            }
            return { cpuPercent: 18, cores: 14, ramPercent: 46, diskPercent: 62 };
          case "host_details":
            return {
              hostname: args.place === "host" ? "mango-vps-01" : "macbook-pro",
              os: args.place === "host" ? "Ubuntu 24.04 LTS" : "macOS 15.2",
              uptimeSecs: 412800,
              cores: args.place === "host" ? 8 : 14,
              load: [1.4, 1.2, 1.0],
              ramUsed: 8_589_934_592,
              ramTotal: 17_179_869_184,
              diskUsed: 82_000_000_000,
              diskTotal: 200_000_000_000,
            };
          case "mods":
            return {
              folder: "/Users/fernando/.mango/mods",
              entries: [],
              configs: {
                "subscription-usage": {
                  providers: [
                    { id: "claude", place: "local" },
                    { id: "antigravity", place: "local" },
                  ],
                  hidden: [],
                  commands: {},
                },
              },
              configError: null,
            };
          case "run_command": {
            const joined = [args.program, ...(args.args ?? [])].join(" ");
            if (joined.includes("claude")) {
              return {
                code: 0,
                stdout: JSON.stringify({
                  type: "control_response",
                  response: {
                    subtype: "success",
                    response: {
                      rate_limits: {
                        five_hour: { utilization: 32, resets_at: null },
                        seven_day: { utilization: 48, resets_at: null },
                      },
                    },
                  },
                }),
                stderr: "",
              };
            }
            if (joined.includes("agy")) {
              return {
                code: 0,
                stdout: JSON.stringify({
                  status: "SUCCESS",
                  command: {
                    data: {
                      groups: [
                        {
                          name: "Gemini",
                          buckets: [
                            { window: "5h", remaining_fraction: 0.78, reset_time: null },
                            { window: "weekly", remaining_fraction: 0.66, reset_time: null },
                          ],
                        },
                      ],
                    },
                  },
                }),
                stderr: "",
              };
            }
            return { code: 0, stdout: "", stderr: "" };
          }
          case "attach": {
            const id = nextAttachmentId++;
            const key = args.place + ":" + String(args.session);
            const text = cfg.terminals[key] ?? cfg.terminals["host:101"] ?? "";
            const bytes = encoder.encode(text);
            setTimeout(() => {
              sendChannel(args.output, packFrame(0, bytes));
            }, 30);
            return id;
          }
          case "detach":
          case "resize":
          case "send_input":
            return null;

          case "display_watch": {
            const viewer = nextViewerId++;
            const h264Bytes = new Uint8Array(cfg.h264KeyFrame);
            setTimeout(() => {
              sendChannel(args.output, packFrame(5, new Uint8Array(0)));
              sendChannel(args.output, packDisplayPage("Mango Release v1.0.0", "http://localhost:3000/releases"));
              sendChannel(args.output, packFrame(0, h264Bytes));
            }, 40);
            return viewer;
          }
          case "display_is_page_only":
            return true;
          case "display_control":
            return args.take ? "controlled" : "released";
          case "display_input":
            return "sent";
          case "display_unwatch":
          case "display_resize":
          case "display_open_url":
          case "display_close_tab":
            return null;

          case "bots":
            return args.place === "host" ? structuredClone(bots) : [];
          case "bot_providers":
          case "check_bot_providers":
            return structuredClone(providers);
          case "bot_models":
            return args.provider === "claude"
              ? [{ id: "claude-opus-4-6", name: "Claude Opus 4.6" }]
              : [{ id: "gemini-3-pro", name: "Gemini 3 Pro" }];
          case "bot_history":
            return structuredClone(botHistoryMap[args.place + ":" + String(args.bot)] ?? { messages: [], replying: null });
          case "send_to_bot": {
            const channel = args.chunks;
            const streamPromise = new Promise((resolve) => {
              activeBotStream = (step) => {
                if (step === 1) {
                  sendChannel(channel, {
                    type: "tool-started",
                    call: 10,
                    action: { name: "prompt_agent", agent: 101, text: "mango session new api-worker && mango session new ui-worker" },
                  });
                } else if (step === 2) {
                  sendChannel(channel, {
                    type: "tool-ended",
                    call: 10,
                    outcome: { type: "text", text: "Spawned api-worker (#105) and ui-worker (#106) on vps" },
                  });
                  sendChannel(channel, {
                    type: "tool-started",
                    call: 11,
                    action: { name: "wait_agent", agent: 105, seconds: 15 },
                  });
                  sendChannel(channel, {
                    type: "tool-ended",
                    call: 11,
                    outcome: { type: "text", text: "api-worker: 74/74 transport tests ok · ui-worker: desktop check clean" },
                  });
                  sendChannel(channel, {
                    type: "text",
                    delta: "Spun up both isolated worktrees on VPS under \`release-v1\` and dispatched \`./scripts/check\`.\\n\\n",
                  });
                } else if (step === 3) {
                  sendChannel(channel, {
                    type: "text",
                    delta: "- **api-worker** (\`claude\`): 74/74 transport & QUIC checks green\\n- **ui-worker** (\`agy\`): desktop typecheck & bundle verified\\n\\nBoth workers are live in your sidebar tree — I'll ping your iPhone when release checks complete.",
                  });
                  sendChannel(channel, { type: "finished" });
                  endChannel(channel);
                  activeBotStream = null;
                  resolve(null);
                }
              };
            });
            return streamPromise;
          }
          case "stop_bot":
          case "clear_bot":
            return null;

          case "home_dir":
            return args.place === "host" ? "/home/dev/mango-ade" : "/Users/fernando/Documents/mango-ade";
          case "list_entries":
            return [
              { name: "apps", kind: "directory", size: 4096, modifiedMs: now - 60_000, readable: true },
              { name: "crates", kind: "directory", size: 4096, modifiedMs: now - 90_000, readable: true },
              { name: "scripts", kind: "directory", size: 4096, modifiedMs: now - 180_000, readable: true },
              { name: "Cargo.toml", kind: "file", size: 2840, modifiedMs: now - 120_000, readable: true },
              { name: "Cargo.lock", kind: "file", size: 148_220, modifiedMs: now - 120_000, readable: true },
              { name: "README.md", kind: "file", size: 6420, modifiedMs: now - 300_000, readable: true },
              { name: "package.json", kind: "file", size: 1180, modifiedMs: now - 360_000, readable: true },
            ];
          case "transfers":
          case "vault_entries":
          case "skill_status":
            return [];
          default:
            return null;
        }
      },
    };
  })();`
}

async function centerOf(locator) {
  await locator.waitFor({ state: "visible", timeout: 10000 })
  const box = await locator.boundingBox()
  if (!box) throw new Error("Element has no bounding box")
  return {
    x: Math.round(box.x + box.width / 2),
    y: Math.round(box.y + box.height / 2),
    box: {
      x: Math.round(box.x),
      y: Math.round(box.y),
      width: Math.round(box.width),
      height: Math.round(box.height),
    },
  }
}

async function captureDesktop(browser, baseUrl, h264KeyFrame, terminals) {
  mkdirSync(DESKTOP_OUT_DIR, { recursive: true })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
  })
  const page = await context.newPage()
  const errors = []
  page.on("pageerror", (err) => { console.error("[pageerror]", err.message); errors.push(`pageerror: ${err.message}`) })
  page.on("console", (msg) => {
    if (msg.type() === "error") { console.error("[console.error]", msg.text()); errors.push(`console.error: ${msg.text()}`) }
  })

  await page.addInitScript(
    buildInitScript({ mode: "desktop", h264KeyFrame, terminals }),
  )
  await page.goto(baseUrl, { waitUntil: "networkidle" })
  await page.waitForSelector('[data-brand="mango"]', { timeout: 15000 })
  await page.waitForSelector("aside [data-session='local:201']", { timeout: 15000 })

  const coords = {}

  const launchRow = page.locator("aside [data-session='local:201']").first()
  const releaseRow = page.locator("aside [data-session='host:101']").first()

  await launchRow.click()
  await page.waitForSelector(".xterm", { timeout: 15000 })
  await page.waitForTimeout(900)
  await page.screenshot({ path: path.join(DESKTOP_OUT_DIR, "01-launch-video.png") })

  coords.releaseRow = await centerOf(releaseRow)
  await releaseRow.click()
  await page.waitForTimeout(600)
  await page.screenshot({ path: path.join(DESKTOP_OUT_DIR, "02-release-v1.png") })

  const newTabBtn = page.locator('[aria-label="New tab"]').first()
  coords.newTabBtn = await centerOf(newTabBtn)
  await newTabBtn.click()
  await page.waitForTimeout(350)
  const newBrowserItem = page.getByRole("menuitem", { name: "New browser tab" }).first()
  coords.newBrowserItem = await centerOf(newBrowserItem)
  await page.screenshot({ path: path.join(DESKTOP_OUT_DIR, "03-tab-menu.png") })

  await newBrowserItem.click()
  await page.waitForSelector('button:has-text("Take control"):not([disabled])', { timeout: 15000 })
  await page.waitForTimeout(500)
  const takeControlBtn = page.locator('button:has-text("Take control")').first()
  coords.takeControlBtn = await centerOf(takeControlBtn)
  await page.screenshot({ path: path.join(DESKTOP_OUT_DIR, "04-browser-view.png") })

  await takeControlBtn.click()
  await page.waitForSelector('button:has-text("Release control")', { timeout: 10000 })
  await page.waitForTimeout(350)
  await page.screenshot({ path: path.join(DESKTOP_OUT_DIR, "05-browser-controlling.png") })

  const shipperRow = page.locator('aside [data-bot="host:1"]').first()
  coords.shipperRow = await centerOf(shipperRow)
  await shipperRow.click()
  await page.waitForSelector('textarea[aria-label="Message Shipper"]', { timeout: 15000 })
  await page.waitForTimeout(650)
  const composer = page.locator('textarea[aria-label="Message Shipper"]').first()
  coords.botComposer = await centerOf(composer)
  await page.screenshot({ path: path.join(DESKTOP_OUT_DIR, "06-bot-idle.png") })

  await composer.click()
  for (let i = 1; i <= TYPING_STEPS; i++) {
    const count = Math.round((BOT_PROMPT.length * i) / TYPING_STEPS)
    await composer.fill(BOT_PROMPT.slice(0, count))
    await page.waitForTimeout(80)
    const idx = String(i).padStart(2, "0")
    await page.screenshot({ path: path.join(DESKTOP_OUT_DIR, `07-bot-type-${idx}.png`) })
  }

  const sendBtn = page.locator('button[aria-label="Send"]').first()
  coords.botSendBtn = await centerOf(sendBtn)
  await sendBtn.click()
  await page.waitForTimeout(220)
  await page.evaluate(() => window.__MANGO_CAPTURE__.advanceBotStream(1))
  await page.waitForTimeout(350)
  await page.screenshot({ path: path.join(DESKTOP_OUT_DIR, "08-bot-stream-01.png") })

  await page.evaluate(() => {
    window.__MANGO_CAPTURE__.advanceBotStream(2)
    window.__MANGO_CAPTURE__.spawnWorkers()
  })
  await page.waitForTimeout(450)
  await page.screenshot({ path: path.join(DESKTOP_OUT_DIR, "08-bot-stream-02.png") })

  await page.evaluate(() => window.__MANGO_CAPTURE__.advanceBotStream(3))
  await page.waitForTimeout(550)
  await page.screenshot({ path: path.join(DESKTOP_OUT_DIR, "08-bot-stream-03.png") })

  const apiWorkerRow = page.locator("aside [data-session='host:105']").first()
  coords.apiWorkerRow = await centerOf(apiWorkerRow)
  await apiWorkerRow.click()
  await page.waitForTimeout(600)
  await page.screenshot({ path: path.join(DESKTOP_OUT_DIR, "09-workers-spawned.png") })

  await context.close()
  if (errors.length > 0) {
    console.warn("[desktop capture warnings]", errors.join(" | "))
  }
  return coords
}

async function captureMobile(browser, baseUrl, h264KeyFrame, terminals) {
  mkdirSync(MOBILE_OUT_DIR, { recursive: true })
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
  })
  const page = await context.newPage()
  const errors = []
  page.on("pageerror", (err) => { console.error("[pageerror]", err.message); errors.push(`pageerror: ${err.message}`) })
  page.on("console", (msg) => {
    if (msg.type() === "error") { console.error("[console.error]", msg.text()); errors.push(`console.error: ${msg.text()}`) }
  })

  await page.addInitScript(
    buildInitScript({ mode: "mobile", h264KeyFrame, terminals }),
  )
  await page.goto(`${baseUrl}?mobile=1`, { waitUntil: "networkidle" })
  await page.addStyleTag({
    content: `
      .mobile-safe-top { padding-top: 54px !important; }
      .mobile-safe-bottom { padding-bottom: 24px !important; }
    `,
  })
  await page.waitForSelector("[data-mobile-app]", { timeout: 15000 })
  await page.waitForSelector(".xterm", { timeout: 15000 })
  await page.waitForTimeout(750)

  const coords = {}

  await page.screenshot({ path: path.join(MOBILE_OUT_DIR, "01-release-v1.png") })

  const drawerToggle = page.locator("[data-mobile-drawer-toggle]").first()
  coords.drawerToggle = await centerOf(drawerToggle)
  await drawerToggle.click()
  await page.waitForSelector('[data-mobile-session="host:104"]', { timeout: 10000 })
  await page.waitForTimeout(450)
  await page.screenshot({ path: path.join(MOBILE_OUT_DIR, "03-drawer-open.png") })

  const shipperDrawerRow = page.locator('[data-mobile-drawer] button, [data-mobile-drawer] [role="button"]').filter({ hasText: "Shipper" }).first()
  const shipperFallback = page.getByText("Shipper", { exact: true }).first()
  const shipperTarget = (await shipperDrawerRow.count()) ? shipperDrawerRow : shipperFallback
  coords.drawerShipper = await centerOf(shipperTarget)

  const authSessionRow = page.locator('[data-mobile-session="host:104"]').first()
  await authSessionRow.click()
  await page.waitForTimeout(650)
  await page.screenshot({ path: path.join(MOBILE_OUT_DIR, "02-auth-refactor.png") })

  await drawerToggle.click()
  await page.waitForTimeout(450)
  await shipperTarget.click()
  await page.waitForTimeout(850)
  await page.screenshot({ path: path.join(MOBILE_OUT_DIR, "04-bot-view.png") })

  await drawerToggle.click()
  await page.waitForTimeout(450)
  const filesItem = page.getByRole("button", { name: "Files" }).first()
  coords.drawerFiles = await centerOf(filesItem)
  await filesItem.click()
  await page.waitForTimeout(550)
  await page.screenshot({ path: path.join(MOBILE_OUT_DIR, "05-files-view.png") })

  await drawerToggle.click()
  await page.waitForTimeout(450)
  await page.locator('[data-mobile-session="host:101"]').first().click()
  await page.waitForTimeout(650)

  const composerToggle = page.locator("[data-touch-keys-trigger]").first()
  coords.composerToggle = await centerOf(composerToggle)
  await composerToggle.click()
  await page.getByRole("menuitem", { name: "Esc" }).waitFor({ timeout: 10000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(MOBILE_OUT_DIR, "06-terminal-keys.png") })

  await context.close()
  if (errors.length > 0) {
    console.warn("[mobile capture warnings]", errors.join(" | "))
  }
  return coords
}

async function main() {
  const { chromium } = loadPlaywright()
  const port = await getFreePort()
  const baseUrl = `http://127.0.0.1:${port}/`
  const vite = spawn("pnpm", ["--dir", DESKTOP_DIR, "dev", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
    stdio: "ignore",
    detached: true,
  })
  vite.unref()
  let browser = null
  try {
    await waitForServer(baseUrl)
    browser = await chromium.launch({ headless: true })
    const h264KeyFrame = await renderBrowserPreviewH264(browser)
    const terminals = buildTerminalSnapshots()

    const desktopCoords = await captureDesktop(browser, baseUrl, h264KeyFrame, terminals.desktop)
    const mobileCoords = await captureMobile(browser, baseUrl, h264KeyFrame, terminals.mobile)

    mkdirSync(path.dirname(MANIFEST_PATH), { recursive: true })
    const manifest = {
      desktop: { width: 1440, height: 900, scale: 2, typingSteps: TYPING_STEPS, botPrompt: BOT_PROMPT, coords: desktopCoords },
      mobile: { width: 390, height: 844, scale: 3, coords: mobileCoords },
    }
    writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + "\n")
    console.log("Captured real Mango Desktop & iOS frames successfully.")
    console.log("Manifest:", MANIFEST_PATH)
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (vite.pid) {
      try {
        process.kill(-vite.pid, "SIGTERM")
      } catch {}
      await new Promise((r) => setTimeout(r, 250))
      try {
        process.kill(-vite.pid, "SIGKILL")
      } catch {}
    }
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})