import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it } from "vitest"

import { Dialog } from "@/components/ui/dialog"

import { BotForm } from "./bot-dialog"
import { BotHeaderActions } from "./bot-view"
import { ActiveCallPanel, IncomingCallCard } from "./call-overlay"
import type { CallSnapshot, VoiceSettings } from "./calls-ipc"
import { applyCallSnapshot, callStore, isVoiceConfigured } from "./calls-store"
import type { Bot, Provider } from "./ipc"

const READY_PROVIDERS: readonly Provider[] = [
  {
    id: "demo",
    label: "Demo Provider",
    restricted: true,
    status: { state: "ready" },
    efforts: [],
  },
]

const SAMPLE_RINGING_CALL: CallSnapshot = {
  place: "host",
  callId: "call-42",
  bot: 7,
  botName: "OpsBot",
  botAvatar: { shape: "circle", color: "#38bdf8" },
  direction: "outbound-bot",
  state: "ringing",
  endReason: null,
  reason: "Staging deploy failed with exit 1",
  openingLine: "Hey Fernando, the staging deploy just failed.",
  startedAtMs: 1_700_000_000_000,
  answeredAtMs: null,
  endedAtMs: null,
  turns: [],
}

const SAMPLE_ACTIVE_CALL: CallSnapshot = {
  ...SAMPLE_RINGING_CALL,
  state: "active",
  answeredAtMs: 1_700_000_005_000,
  turns: [
    { speaker: "bot", text: "Hey Fernando, the staging deploy just failed.", atMs: 1_700_000_005_100 },
    { speaker: "user", text: "Roll it back right away.", atMs: 1_700_000_010_000 },
  ],
}

const noop = () => {}

describe("Bot voice calls UI and state", () => {
  beforeEach(() => {
    callStore.set({
      call: null,
      phase: "idle",
      muted: false,
      ringtoneMuted: false,
      autoVad: true,
      audioLevel: 0,
      error: null,
      busy: false,
    })
  })

  it("renders per-bot voice call fields in BotForm", () => {
    const existing: Bot = {
      id: 7,
      spec: {
        name: "OpsBot",
        avatar: { shape: "circle", color: "#38bdf8" },
        provider: "demo",
        model: null,
        effort: null,
        soul: "Direct and calm.",
        instructions: "",
        turn_reminder: "",
        calls_enabled: true,
        call_rules: "Call me on failed deployments.",
        voice_id: "fish-voice-123",
        call_cooldown_secs: 600,
      },
    }

    const html = renderToStaticMarkup(
      <Dialog open>
        <BotForm editing={existing} place="host" providers={READY_PROVIDERS} onSaved={noop} />
      </Dialog>,
    )

    expect(html).toContain('data-bot-field="calls_enabled"')
    expect(html).toContain('name="call_rules"')
    expect(html).toContain("Call me on failed deployments.")
    expect(html).toContain('name="voice_id"')
    expect(html).toContain("fish-voice-123")
    expect(html).toContain('name="call_cooldown_secs"')
    expect(html).toContain("600")
  })

  it("renders incoming call overlay with accept, decline, and mute controls", () => {
    const html = renderToStaticMarkup(
      <IncomingCallCard busy={false} call={SAMPLE_RINGING_CALL} mobile={false} ringtoneMuted={false} />,
    )

    expect(html).toContain('data-call-overlay="incoming"')
    expect(html).toContain("OpsBot")
    expect(html).toContain("Staging deploy failed with exit 1")
    expect(html).toContain('data-call-action="accept"')
    expect(html).toContain('data-call-action="decline"')
    expect(html).toContain("data-call-mute-ring")
  })

  it("renders active call overlay with live transcript, controls, and text fallback", () => {
    const html = renderToStaticMarkup(
      <ActiveCallPanel
        audioLevel={0.4}
        autoVad
        busy={false}
        call={SAMPLE_ACTIVE_CALL}
        error={null}
        mobile={false}
        muted={false}
        phase="listening"
      />,
    )

    expect(html).toContain('data-call-overlay="active"')
    expect(html).toContain("OpsBot")
    expect(html).toContain("Listening")
    expect(html).toContain("Hey Fernando, the staging deploy just failed.")
    expect(html).toContain("Roll it back right away.")
    expect(html).toContain('data-call-action="mute"')
    expect(html).toContain('data-call-action="end"')
    expect(html).toContain('data-call-action="interrupt"')
  })

  it("renders call button in BotHeaderActions", () => {
    const html = renderToStaticMarkup(
      <BotHeaderActions
        onDeleteBot={noop}
        onEditBot={noop}
        onOpenConnectMcps={noop}
        onOpenScreen={noop}
        onOpenTasks={noop}
        onStartCall={noop}
      />,
    )
    expect(html).toContain('data-bot-action="call-bot"')
  })

  it("transitions callStore cleanly through ringing, active, and ended snapshots", () => {
    applyCallSnapshot(SAMPLE_RINGING_CALL)
    expect(callStore.get().call?.callId).toBe("call-42")
    expect(callStore.get().phase).toBe("ringing")

    applyCallSnapshot(SAMPLE_ACTIVE_CALL)
    expect(callStore.get().call?.state).toBe("active")
    expect(callStore.get().phase).toBe("listening")

    applyCallSnapshot({
      ...SAMPLE_ACTIVE_CALL,
      state: "ended",
      endReason: "ended-by-user",
      endedAtMs: 1_700_000_030_000,
    })
    expect(callStore.get().call).toBeNull()
    expect(callStore.get().phase).toBe("idle")
  })

  it("checks Mistral API key when Mistral is the configured TTS provider", () => {
    const base: VoiceSettings = {
      supported: true,
      enabled: true,
      ttsProvider: "mistral",
      sttProvider: "auto",
      fishVoiceId: null,
      fishModel: "s2.1-pro",
      elevenlabsVoiceId: null,
      elevenlabsModel: "eleven_flash_v2_5",
      mistralVoiceId: "en_paul_neutral",
      mistralModel: "voxtral-mini-tts-3",
      quietHoursEnabled: false,
      quietHoursStart: "22:00",
      quietHoursEnd: "08:00",
      maxCallDurationSecs: 600,
      defaultCooldownSecs: 300,
      hasFishApiKey: false,
      hasElevenlabsApiKey: false,
      hasOpenaiApiKey: false,
      hasMistralApiKey: false,
    }

    expect(isVoiceConfigured(base)).toBe(false)
    expect(isVoiceConfigured({ ...base, hasMistralApiKey: true })).toBe(true)
    expect(isVoiceConfigured({ ...base, hasMistralApiKey: true, enabled: false })).toBe(false)
  })

  it("supports setup label on always-visible BotHeaderActions call button", () => {
    const html = renderToStaticMarkup(
      <BotHeaderActions
        callLabel="Set up voice calls"
        onDeleteBot={noop}
        onEditBot={noop}
        onOpenConnectMcps={noop}
        onOpenScreen={noop}
        onOpenTasks={noop}
        onStartCall={noop}
      />,
    )
    expect(html).toContain('data-bot-action="call-bot"')
    expect(html).toContain('aria-label="Set up voice calls"')
  })
})
