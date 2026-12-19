import { RiCloseLine, RiFileList3Line, RiCursorLine, RiDeleteBinLine, RiDownloadLine, RiRefreshLine, RiDragMove2Line, RiKeyboardLine, RiMarkPenLine, RiMicLine, RiSpeedLine, RiUserVoiceLine } from "@remixicon/react"
import { useEffect, useState } from "react"

import { Chip } from "@/components/base/badges/chip"
import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { Select, SelectItem } from "@/components/base/select/select"
import { Switch } from "@/components/base/switch/switch"
import { Textarea } from "@/components/base/textarea/textarea"
import {
  cancelVoiceModelDownload,
  deleteVoiceModel,
  downloadVoiceModel,
  microphones,
  openLiveLogs,
  saveLiveSettings,
  type Microphone,
  type LiveSettings,
  type VoiceModelInfo,
  type VoiceModelStatus,
} from "@/live-control/ipc"
import { PermissionsChecklist } from "@/live-control/permissions"
import { report } from "@/lib/report"
import { liveStore, refreshLive, startLiveControl } from "@/live-control/store"

import { LiveEngineGroup } from "./live-engine-group"
import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

export const LIVE_CONTROL_LABEL = "Live Control"

const VOICE_STATE: Record<VoiceModelStatus["state"], string> = {
  built_in: "Built in",
  not_downloaded: "Not downloaded",
  downloading: "Downloading",
  ready: "Ready",
  unavailable: "Unavailable",
}

function segmented<T extends string>(values: readonly T[], keys: Set<unknown>): T | undefined {
  return values.find((value) => keys.has(value))
}

function VoiceModelActions({ model, status, onDeleted }: { model: VoiceModelInfo; status: VoiceModelStatus | undefined; onDeleted: (settings: LiveSettings) => void }) {
  if (status === undefined || status.state === "built_in") return null
  if (status.state === "downloading") {
    return (
      <Button leadingIcon={RiCloseLine} size="small" variant="secondary" onClick={() => void cancelVoiceModelDownload(model.engine).catch(report)}>
        Cancel
      </Button>
    )
  }
  if (status.state === "ready") {
    if (!model.download) return null
    return (
      <Button leadingIcon={RiDeleteBinLine} size="small" variant="secondary" onClick={() => void deleteVoiceModel(model.engine).then(onDeleted).catch(report)}>
        Delete
      </Button>
    )
  }
  const retry = status.state === "unavailable"
  return (
    <Button leadingIcon={retry ? RiRefreshLine : RiDownloadLine} size="small" variant="secondary" onClick={() => void downloadVoiceModel(model.engine).catch(report)}>
      {retry ? "Retry" : "Download"}
    </Button>
  )
}

const SYSTEM_MICROPHONE = "system-default"

function MicrophoneRow({ settings, save }: { settings: LiveSettings; save: (change: Partial<LiveSettings>) => void }) {
  const [inputs, setInputs] = useState<Microphone[]>([])
  const enabled = liveStore.use((view) => view.enabled)
  const level = liveStore.use((view) => view.level)
  useEffect(() => {
    microphones().then(setInputs).catch(report)
  }, [])
  const fallback = inputs.find((input) => input.default)?.name
  const missing = settings.microphone !== "" && !inputs.some((input) => input.id === settings.microphone)
  return (
    <SettingsRow
      detail={enabled ? "Speak to check the level. Live Control is listening." : "Pick the microphone Live Control listens to."}
      icon={<RiMicLine size={16} />}
      title="Microphone"
    >
      {enabled ? (
        <span aria-hidden className="h-1.5 w-16 overflow-hidden rounded-full bg-background-tertiary-default" data-live-level="">
          <span className="block h-full rounded-full bg-button-primary transition-[width] duration-75" style={{ width: `${String(Math.round(Math.min(1, level) * 100))}%` }} />
        </span>
      ) : null}
      <Select
        aria-label="Microphone"
        className="w-60"
        size="sm"
        value={settings.microphone === "" ? SYSTEM_MICROPHONE : settings.microphone}
        onChange={(next) => {
          if (typeof next === "string") save({ microphone: next === SYSTEM_MICROPHONE ? "" : next })
        }}
      >
        <SelectItem id={SYSTEM_MICROPHONE} textValue="System default">
          {fallback ? `System default (${fallback})` : "System default"}
        </SelectItem>
        {missing ? (
          <SelectItem id={settings.microphone} textValue="Disconnected microphone">
            Disconnected microphone
          </SelectItem>
        ) : null}
        {inputs.map((input) => (
          <SelectItem key={input.id} id={input.id} textValue={input.name}>
            {input.name}
          </SelectItem>
        ))}
      </Select>
    </SettingsRow>
  )
}

function VoiceModels({ settings, save, onDeleted }: { settings: LiveSettings; save: (change: Partial<LiveSettings>) => void; onDeleted: (settings: LiveSettings) => void }) {
  const catalog = liveStore.use((view) => view.status?.voiceCatalog ?? [])
  const statuses = liveStore.use((view) => view.voice)
  const byEngine = new Map(statuses.map((known) => [known.engine, known]))
  return (
    <SettingsGroup data-live-voice="" title="Voice (on this computer)">
      <MicrophoneRow save={save} settings={settings} />
      {catalog.map((model) => {
        const status = byEngine.get(model.engine)
            const usable = status?.state === "built_in" || status?.state === "ready"
        return (
          <SettingsRow
            key={model.engine}
            data-live-voice-engine={model.engine}
            detail={
              <>
                {model.detail}
                {model.sizeMb > 0 ? ` About ${String(model.sizeMb)} MB.` : ""}
                {status?.reason ? <span className="block text-text-tertiary">{status.reason}</span> : null}
              </>
            }
            icon={<RiMicLine size={16} />}
            title={model.label}
          >
            <Chip color={usable ? "lime" : status?.state === "downloading" ? "blue" : "neutral"} variant="caption">
              {status ? VOICE_STATE[status.state] : "Checking"}
              {status?.state === "downloading" && status.progress !== undefined ? ` ${String(Math.round(status.progress * 100))}%` : ""}
            </Chip>
            <VoiceModelActions model={model} status={status} onDeleted={onDeleted} />
          </SettingsRow>
        )
      })}
      <SettingsRow detail="Recognition language. Auto detects Spanish or English as you speak." icon={<RiMicLine size={16} />} title="Language">
        <SegmentedControl
          aria-label="Voice language"
          selectedKeys={[settings.voice_language]}
          onSelectionChange={(keys) => {
            const next = segmented(["auto", "es", "en"] as const, keys)
            if (next) save({ voice_language: next })
          }}
        >
          <SegmentedControlItem id="auto">Auto</SegmentedControlItem>
          <SegmentedControlItem id="es">Español</SegmentedControlItem>
          <SegmentedControlItem id="en">English</SegmentedControlItem>
        </SegmentedControl>
      </SettingsRow>
      <SettingsRow detail="Higher hears quieter speech and ends a sentence sooner." icon={<RiMicLine size={16} />} title="Voice detection sensitivity">
        <input
          aria-label="Voice detection sensitivity"
          className="w-36 accent-[var(--color-button-primary)]"
          data-live-vad=""
          max={100}
          min={0}
          type="range"
          value={Math.round(settings.vad_sensitivity * 100)}
          onChange={(event) => {
            save({ vad_sensitivity: Number(event.target.value) / 100 })
          }}
        />
        <span className="w-9 text-end text-caption-1-medium text-text-secondary tabular-nums">{Math.round(settings.vad_sensitivity * 100)}%</span>
      </SettingsRow>
      <SettingsRow detail="Short spoken status from the macOS voice. Off by default." icon={<RiUserVoiceLine size={16} />} title="Spoken feedback">
        <Switch
          aria-label="Spoken feedback"
          isSelected={settings.speak_feedback}
          size="sm"
          onChange={(on) => {
            save({ speak_feedback: on })
          }}
        />
      </SettingsRow>
    </SettingsGroup>
  )
}

export function LiveControlSection() {
  const initial = liveStore.use((view) => view.status?.settings ?? null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    void startLiveControl()
    refreshLive().catch((failure: unknown) => {
      setError(String(failure))
    })
  }, [])
  if (initial === null) {
    return (
      <div className="max-w-2xl" data-settings="live-control">
        <SectionTitle detail="Live Control sees your screen and acts on it while you talk." title={LIVE_CONTROL_LABEL} />
        {error ? (
          <p className="text-body-2-regular text-text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    )
  }
  return <LiveControlForm initial={initial} />
}

function LiveControlForm({ initial }: { initial: LiveSettings }) {
  const status = liveStore.use((view) => view.status)
  const [settings, setSettings] = useState<LiveSettings>(initial)
  const [error, setError] = useState<string | null>(null)
  const save = (change: Partial<LiveSettings>) => {
    const next = { ...settings, ...change }
    setSettings(next)
    saveLiveSettings(next)
      .then((saved) => {
        setError(null)
        if (status) liveStore.set({ ...liveStore.get(), status: { ...status, settings: saved } })
      })
      .catch((failure: unknown) => {
        setError(`Could not save: ${String(failure)}`)
      })
  }
  return (
    <div className="max-w-2xl" data-settings="live-control">
      <SectionTitle
        detail="Live Control sees your screen and acts on it while you talk. Frames stay in memory on this computer and the screen is never sent anywhere."
        title={LIVE_CONTROL_LABEL}
      />
      {error ? (
        <p className="mb-4 text-body-2-regular break-words text-text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <LiveEngineGroup settings={settings} />
      <SettingsGroup data-live-behavior="" title="Behavior">
        <SettingsRow detail="How fast the cursor glides and how long it waits between actions." icon={<RiSpeedLine size={16} />} title="Action speed">
          <SegmentedControl
            aria-label="Action speed"
            selectedKeys={[settings.action_speed]}
            onSelectionChange={(keys) => {
              const next = segmented(["deliberate", "balanced", "fast"] as const, keys)
              if (next) save({ action_speed: next })
            }}
          >
            <SegmentedControlItem id="deliberate">Deliberate</SegmentedControlItem>
            <SegmentedControlItem id="balanced">Balanced</SegmentedControlItem>
            <SegmentedControlItem id="fast">Fast</SegmentedControlItem>
          </SegmentedControl>
        </SettingsRow>
        <SettingsRow detail="Act uses the mouse and keyboard. Guide only points and explains." icon={<RiCursorLine size={16} />} title="Default mode">
          <SegmentedControl
            aria-label="Default mode"
            selectedKeys={[settings.mode]}
            onSelectionChange={(keys) => {
              const next = segmented(["act", "guide"] as const, keys)
              if (next) save({ mode: next })
            }}
          >
            <SegmentedControlItem id="act">Act</SegmentedControlItem>
            <SegmentedControlItem id="guide">Guide</SegmentedControlItem>
          </SegmentedControl>
        </SettingsRow>
        <SettingsRow detail="Moving the mouse or typing hands control back to you." icon={<RiDragMove2Line size={16} />} title="Pause when you take over">
          <Switch aria-label="Pause when you take over" isSelected={settings.pause_on_user_input} size="sm" onChange={(on) => { save({ pause_on_user_input: on }); }} />
        </SettingsRow>
        <SettingsRow detail="Cursor, ripples, circles, arrows and notes drawn over your screen." icon={<RiMarkPenLine size={16} />} title="Screen overlay">
          <Switch aria-label="Screen overlay" isSelected={settings.overlay} size="sm" onChange={(on) => { save({ overlay: on }); }} />
        </SettingsRow>
        <SettingsRow detail="Turns Live Control on or off from any app." icon={<RiKeyboardLine size={16} />} title="Global hotkey">
          <Input
            aria-label="Global hotkey"
            className="w-40"
            size="small"
            value={settings.hotkey}
            onChange={(value) => {
              setSettings({ ...settings, hotkey: value })
            }}
            onBlur={() => {
              save({ hotkey: settings.hotkey.trim() || "Ctrl+Space" })
            }}
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup data-live-logs="" title="Logs">
        <SettingsRow detail="Every transcript, step, action, reasoning, latency and error, one JSON line each." icon={<RiFileList3Line size={16} />} title="Live Control log">
          <Button size="small" variant="secondary" onClick={() => void openLiveLogs().catch(report)}>
            Show in Finder
          </Button>
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup data-live-instructions="" title="Custom instructions">
        <div className="py-3 pe-3">
          <Textarea
            aria-label="Custom instructions"
            placeholder="Use Apple Mail for email. Prefer Safari for web pages."
            rows={3}
            value={settings.custom_instructions}
            onChange={(value) => {
              setSettings({ ...settings, custom_instructions: value })
            }}
            onBlur={() => {
              save({ custom_instructions: settings.custom_instructions })
            }}
          />
        </div>
      </SettingsGroup>
      <VoiceModels
        save={save}
        settings={settings}
        onDeleted={(saved) => {
          setSettings(saved)
          if (status) liveStore.set({ ...liveStore.get(), status: { ...status, settings: saved } })
        }}
      />
      <PermissionsChecklist />
    </div>
  )
}
