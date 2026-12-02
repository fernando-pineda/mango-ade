import { useCallback, useEffect, useState } from "react"

import { playAudioClip, unlockCallAudio } from "@/bots/calls-audio"
import {
  getVoiceSettings,
  listVoices,
  saveVoiceSettings,
  testVoice,
  type SttProvider,
  type VoiceOption,
  type VoiceProvider,
  type VoiceSettings,
} from "@/bots/calls-ipc"
import { updateCachedVoiceSettings } from "@/bots/calls-store"
import { BellIcon } from "@/components/animate-ui/icons/bell"
import { CheckIcon } from "@/components/animate-ui/icons/check"
import { CloudDownloadIcon } from "@/components/animate-ui/icons/cloud-download"
import { GaugeIcon } from "@/components/animate-ui/icons/gauge"
import { KeyIcon } from "@/components/animate-ui/icons/key"
import { LayersIcon } from "@/components/animate-ui/icons/layers"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { MicIcon } from "@/components/animate-ui/icons/mic"
import { PhoneIcon, Volume2Icon } from "@/bots/call-icons"
import { RefreshCwIcon } from "@/components/animate-ui/icons/refresh-cw"
import { SparklesIcon } from "@/components/animate-ui/icons/sparkles"
import { TriangleAlertIcon } from "@/components/animate-ui/icons/triangle-alert"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import type { PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { openUpdatesSettings } from "@/state/compatibility"
import { placesStore } from "@/state/places"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

const TTS_LABELS: Record<VoiceProvider, string> = {
  "fish-audio": "Fish Audio",
  "eleven-labs": "ElevenLabs",
  mistral: "Mistral (Voxtral)",
}

const STT_LABELS: Record<SttProvider, string> = {
  auto: "Auto (match TTS provider)",
  "fish-audio": "Fish Audio ASR",
  "eleven-labs": "ElevenLabs Scribe",
  "open-ai": "OpenAI Whisper / Transcribe",
  mistral: "Mistral Voxtral",
}

function PlaceVoiceSettings({ snapshot }: { snapshot: PlaceSnapshot }) {
  const [loaded, setLoaded] = useState<VoiceSettings | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [enabled, setEnabled] = useState(false)
  const [ttsProvider, setTtsProvider] = useState<VoiceProvider>("fish-audio")
  const [sttProvider, setSttProvider] = useState<SttProvider>("auto")
  const [fishVoiceId, setFishVoiceId] = useState("")
  const [fishModel, setFishModel] = useState("")
  const [elevenlabsVoiceId, setElevenlabsVoiceId] = useState("")
  const [elevenlabsModel, setElevenlabsModel] = useState("")
  const [mistralVoiceId, setMistralVoiceId] = useState("")
  const [mistralModel, setMistralModel] = useState("")
  const [quietHoursEnabled, setQuietHoursEnabled] = useState(false)
  const [quietHoursStart, setQuietHoursStart] = useState("22:00")
  const [quietHoursEnd, setQuietHoursEnd] = useState("08:00")
  const [maxCallDurationSecs, setMaxCallDurationSecs] = useState("600")
  const [defaultCooldownSecs, setDefaultCooldownSecs] = useState("300")

  const [fishApiKey, setFishApiKey] = useState("")
  const [elevenlabsApiKey, setElevenlabsApiKey] = useState("")
  const [openaiApiKey, setOpenaiApiKey] = useState("")
  const [mistralApiKey, setMistralApiKey] = useState("")

  const [voices, setVoices] = useState<VoiceOption[]>([])
  const [loadingVoices, setLoadingVoices] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const hydrate = useCallback(
    (settings: VoiceSettings) => {
      setLoadError(null)
      setLoaded(settings)
      updateCachedVoiceSettings(snapshot.place, settings)
      setEnabled(settings.enabled)
      setTtsProvider(settings.ttsProvider)
      setSttProvider(settings.sttProvider)
      setFishVoiceId(settings.fishVoiceId ?? "")
      setFishModel(settings.fishModel ?? "")
      setElevenlabsVoiceId(settings.elevenlabsVoiceId ?? "")
      setElevenlabsModel(settings.elevenlabsModel ?? "")
      setMistralVoiceId(settings.mistralVoiceId ?? "")
      setMistralModel(settings.mistralModel ?? "")
      setQuietHoursEnabled(settings.quietHoursEnabled)
      setQuietHoursStart(settings.quietHoursStart)
      setQuietHoursEnd(settings.quietHoursEnd)
      setMaxCallDurationSecs(String(settings.maxCallDurationSecs))
      setDefaultCooldownSecs(String(settings.defaultCooldownSecs))
    },
    [snapshot.place],
  )

  useEffect(() => {
    let active = true
    void getVoiceSettings(snapshot.place)
      .then((settings) => {
        if (!active) return
        hydrate(settings)
      })
      .catch((failure: unknown) => {
        if (!active) return
        setLoadError(String(failure))
      })
    return () => {
      active = false
    }
  }, [hydrate, snapshot.place])

  const persist = async (): Promise<VoiceSettings | null> => {
    setSaving(true)
    setError(null)
    setStatusMessage(null)
    try {
      const saved = await saveVoiceSettings(snapshot.place, {
        enabled,
        ttsProvider,
        sttProvider,
        fishVoiceId: fishVoiceId.trim() || null,
        fishModel: fishModel.trim() || null,
        elevenlabsVoiceId: elevenlabsVoiceId.trim() || null,
        elevenlabsModel: elevenlabsModel.trim() || null,
        mistralVoiceId: mistralVoiceId.trim() || null,
        mistralModel: mistralModel.trim() || null,
        quietHoursEnabled,
        quietHoursStart: quietHoursStart.trim() || "22:00",
        quietHoursEnd: quietHoursEnd.trim() || "08:00",
        maxCallDurationSecs: Math.max(30, Number.parseInt(maxCallDurationSecs, 10) || 600),
        defaultCooldownSecs: Math.max(0, Number.parseInt(defaultCooldownSecs, 10) || 300),
        fishApiKey: fishApiKey.trim() || null,
        elevenlabsApiKey: elevenlabsApiKey.trim() || null,
        openaiApiKey: openaiApiKey.trim() || null,
        mistralApiKey: mistralApiKey.trim() || null,
      })
      hydrate(saved)
      setFishApiKey("")
      setElevenlabsApiKey("")
      setOpenaiApiKey("")
      setMistralApiKey("")
      setStatusMessage("Voice settings saved.")
      return saved
    } catch (failure: unknown) {
      setError(String(failure))
      return null
    } finally {
      setSaving(false)
    }
  }

  const selectedVoiceId =
    ttsProvider === "fish-audio" ? fishVoiceId : ttsProvider === "eleven-labs" ? elevenlabsVoiceId : mistralVoiceId
  const selectedModel =
    ttsProvider === "fish-audio" ? fishModel : ttsProvider === "eleven-labs" ? elevenlabsModel : mistralModel

  const handleLoadVoices = async () => {
    setLoadingVoices(true)
    setError(null)
    try {
      if (fishApiKey.trim() || elevenlabsApiKey.trim() || mistralApiKey.trim()) {
        await persist()
      }
      const options = await listVoices(snapshot.place, ttsProvider)
      setVoices(options)
      setStatusMessage(`Loaded ${String(options.length)} voices from ${TTS_LABELS[ttsProvider]}.`)
    } catch (failure: unknown) {
      setError(String(failure))
    } finally {
      setLoadingVoices(false)
    }
  }

  const handleTestVoice = async () => {
    unlockCallAudio()
    setTesting(true)
    setError(null)
    setStatusMessage(null)
    try {
      if (fishApiKey.trim() || elevenlabsApiKey.trim() || mistralApiKey.trim()) {
        const saved = await persist()
        if (saved === null) return
      }
      const voiceId = selectedVoiceId.trim() || null
      const model = selectedModel.trim() || null
      const clip = await testVoice(snapshot.place, ttsProvider, voiceId, model)
      setStatusMessage("Playing test clip…")
      playAudioClip(clip, {
        onEnd: () => {
          setStatusMessage("Test voice played.")
        },
        onError: (msg) => {
          setStatusMessage(null)
          setError(msg)
        },
      })
    } catch (failure: unknown) {
      setStatusMessage(null)
      setError(String(failure))
    } finally {
      setTesting(false)
    }
  }

  if (loadError !== null) {
    return (
      <SettingsGroup data-voice-settings={snapshot.place} title={snapshot.label}>
        <p className="py-2 text-[13px] break-words text-destructive" role="alert">
          {loadError}
        </p>
      </SettingsGroup>
    )
  }

  if (loaded === null) {
    return (
      <SettingsGroup data-voice-settings={snapshot.place} title={snapshot.label}>
        <p className="py-2.5 text-[13px] text-muted-foreground">Loading voice settings…</p>
      </SettingsGroup>
    )
  }

  if (!loaded.supported) {
    return (
      <SettingsGroup data-voice-settings={snapshot.place} title={snapshot.label}>
        <SettingsRow
          detail={
            loaded.protocolWarning?.message ??
            "Update the Mango daemon on this machine to enable bot voice calls."
          }
          icon={<TriangleAlertIcon className="text-amber-400" size={16} />}
          title="Voice calls not supported by this daemon"
        >
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={() => {
              openUpdatesSettings()
            }}
          >
            <CloudDownloadIcon aria-hidden data-icon="inline-start" size={13} />
            Open Updates
          </Button>
        </SettingsRow>
      </SettingsGroup>
    )
  }

  const compatibilityWarning =
    loaded.protocolWarning?.compatibilityMode ? loaded.protocolWarning : null
  const v1Compatibility = compatibilityWarning !== null

  const activeVoiceId = selectedVoiceId
  const setActiveVoiceId =
    ttsProvider === "fish-audio"
      ? setFishVoiceId
      : ttsProvider === "eleven-labs"
        ? setElevenlabsVoiceId
        : setMistralVoiceId
  const activeModel = selectedModel
  const setActiveModel =
    ttsProvider === "fish-audio"
      ? setFishModel
      : ttsProvider === "eleven-labs"
        ? setElevenlabsModel
        : setMistralModel
  const modelPlaceholder =
    ttsProvider === "fish-audio"
      ? "s2.1-pro"
      : ttsProvider === "eleven-labs"
        ? "eleven_flash_v2_5"
        : "voxtral-mini-tts-3"
  const voiceIdPlaceholder = ttsProvider === "mistral" ? "en_paul_neutral" : "Optional voice ID"

  return (
    <div className="space-y-4" data-voice-settings={snapshot.place}>
      {compatibilityWarning !== null ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-[12.5px] text-amber-950 dark:text-amber-200"
          data-voice-compatibility-notice={snapshot.place}
          role="status"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <TriangleAlertIcon aria-hidden className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" size={15} />
            <p className="min-w-0 leading-relaxed">{compatibilityWarning.message}</p>
          </div>
          <Button
            className="text-foreground"
            size="xs"
            type="button"
            variant="outline"
            onClick={() => {
              openUpdatesSettings()
            }}
          >
            <CloudDownloadIcon aria-hidden data-icon="inline-start" size={12} />
            Open Updates
          </Button>
        </div>
      ) : null}
      <SettingsGroup title={`${snapshot.label} · Providers`}>
        <SettingsRow
          detail="Allow bots with calling enabled to ring you and let you start live voice calls."
          icon={<PhoneIcon size={16} />}
          render={<label />}
          title="Enable bot voice calls"
        >
          <Switch checked={enabled} data-setting="voice-enabled" onCheckedChange={setEnabled} />
        </SettingsRow>

        <SettingsRow detail="Synthesizes bot speech during calls." icon={<Volume2Icon size={16} />} title="Text-to-speech provider">
          <Select
            value={ttsProvider}
            onValueChange={(value) => {
              if (value === "fish-audio" || value === "eleven-labs" || value === "mistral") {
                setTtsProvider(value)
                setVoices([])
              }
            }}
          >
            <SelectTrigger aria-label="Text-to-speech provider" className="w-[180px]">
              <SelectValue>{TTS_LABELS[ttsProvider]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="fish-audio">Fish Audio</SelectItem>
              <SelectItem value="eleven-labs">ElevenLabs</SelectItem>
              <SelectItem disabled={v1Compatibility} value="mistral">
                {v1Compatibility ? "Mistral (Voxtral · update daemon)" : "Mistral (Voxtral)"}
              </SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>

        <SettingsRow detail="Transcribes your voice during live calls." icon={<MicIcon size={16} />} title="Speech-to-text provider">
          <Select
            value={sttProvider}
            onValueChange={(value) => {
              if (
                value === "auto" ||
                value === "fish-audio" ||
                value === "eleven-labs" ||
                value === "open-ai" ||
                value === "mistral"
              ) {
                setSttProvider(value)
              }
            }}
          >
            <SelectTrigger aria-label="Speech-to-text provider" className="w-[220px]">
              <SelectValue>{STT_LABELS[sttProvider]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">Auto (match TTS provider)</SelectItem>
              <SelectItem value="fish-audio">Fish Audio ASR</SelectItem>
              <SelectItem value="eleven-labs">ElevenLabs Scribe</SelectItem>
              <SelectItem value="open-ai">OpenAI Whisper / Transcribe</SelectItem>
              <SelectItem value="mistral">Mistral Voxtral</SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={`${snapshot.label} · API keys (Mango Vault)`}>
        <SettingsRow
          detail={loaded.hasFishApiKey ? "Saved in Mango Vault." : "Required for Fish Audio TTS / ASR."}
          icon={<KeyIcon size={16} />}
          title="Fish Audio API key"
        >
          <Input
            aria-label="Fish Audio API key"
            className="w-[240px]"
            placeholder={loaded.hasFishApiKey ? "•••••••• (enter to replace)" : "Paste Fish Audio key"}
            type="password"
            value={fishApiKey}
            onChange={(event) => {
              setFishApiKey(event.target.value)
            }}
          />
        </SettingsRow>

        <SettingsRow
          detail={loaded.hasElevenlabsApiKey ? "Saved in Mango Vault." : "Required for ElevenLabs TTS / Scribe."}
          icon={<KeyIcon size={16} />}
          title="ElevenLabs API key"
        >
          <Input
            aria-label="ElevenLabs API key"
            className="w-[240px]"
            placeholder={loaded.hasElevenlabsApiKey ? "•••••••• (enter to replace)" : "Paste ElevenLabs key"}
            type="password"
            value={elevenlabsApiKey}
            onChange={(event) => {
              setElevenlabsApiKey(event.target.value)
            }}
          />
        </SettingsRow>

        {sttProvider === "open-ai" || loaded.hasOpenaiApiKey ? (
          <SettingsRow
            detail={loaded.hasOpenaiApiKey ? "Saved in Mango Vault." : "Used for OpenAI STT."}
            icon={<KeyIcon size={16} />}
            title="OpenAI API key"
          >
            <Input
              aria-label="OpenAI API key"
              className="w-[240px]"
              placeholder={loaded.hasOpenaiApiKey ? "•••••••• (enter to replace)" : "Paste OpenAI key"}
              type="password"
              value={openaiApiKey}
              onChange={(event) => {
                setOpenaiApiKey(event.target.value)
              }}
            />
          </SettingsRow>
        ) : null}

        <SettingsRow
          detail={
            loaded.hasMistralApiKey
              ? "Saved in Mango Vault."
              : v1Compatibility
                ? "Used for Mistral Voxtral STT (Mistral TTS requires updating this daemon)."
                : "Required for Mistral Voxtral TTS / STT."
          }
          icon={<KeyIcon size={16} />}
          title="Mistral API key"
        >
          <Input
            aria-label="Mistral API key"
            className="w-[240px]"
            placeholder={loaded.hasMistralApiKey ? "•••••••• (enter to replace)" : "Paste Mistral key"}
            type="password"
            value={mistralApiKey}
            onChange={(event) => {
              setMistralApiKey(event.target.value)
            }}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={`${snapshot.label} · Default voice`}>
        <SettingsRow
          detail="Default voice ID used when a bot does not set its own voice override."
          icon={<SparklesIcon size={16} />}
          title="Voice"
        >
          <div className="flex flex-wrap items-center justify-end gap-2">
            {voices.length > 0 ? (
              <Select
                value={activeVoiceId || "__default__"}
                onValueChange={(value) => {
                  if (typeof value === "string") setActiveVoiceId(value === "__default__" ? "" : value)
                }}
              >
                <SelectTrigger aria-label="Voice preset" className="w-[180px]">
                  <SelectValue>
                    {voices.find((voice) => voice.id === activeVoiceId)?.name ?? (activeVoiceId || "Provider default")}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__default__">Provider default</SelectItem>
                  {voices.map((voice) => (
                    <SelectItem key={voice.id} value={voice.id}>
                      {voice.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            <Input
              aria-label="Voice ID"
              className="w-[180px]"
              placeholder={voiceIdPlaceholder}
              value={activeVoiceId}
              onChange={(event) => {
                setActiveVoiceId(event.target.value)
              }}
            />
            <Button
              disabled={loadingVoices}
              size="sm"
              type="button"
              variant="outline"
              onClick={() => {
                void handleLoadVoices()
              }}
            >
              {loadingVoices ? <LoaderIcon animate loop size={13} /> : <RefreshCwIcon size={13} />}
              Load voices
            </Button>
          </div>
        </SettingsRow>

        <SettingsRow
          detail="Leave blank to use the provider default model."
          icon={<LayersIcon size={16} />}
          title="TTS model"
        >
          <Input
            aria-label="TTS model"
            className="w-[220px]"
            placeholder={modelPlaceholder}
            value={activeModel}
            onChange={(event) => {
              setActiveModel(event.target.value)
            }}
          />
        </SettingsRow>

        <SettingsRow
          detail="Synthesize and play a short sample sentence using the selected provider and voice."
          icon={<Volume2Icon size={16} />}
          title="Test voice"
        >
          <Button
            data-voice-test=""
            disabled={testing || saving}
            size="sm"
            type="button"
            variant="outline"
            onClick={() => {
              void handleTestVoice()
            }}
          >
            {testing ? <LoaderIcon animate loop size={13} /> : <Volume2Icon size={13} />}
            {testing ? "Testing…" : "Test voice"}
          </Button>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={`${snapshot.label} · Guardrails & quiet hours`}>
        <SettingsRow
          detail="Block unsolicited bot-initiated calls during quiet hours unless you explicitly asked the bot to call."
          icon={<BellIcon size={16} />}
          render={<label />}
          title="Quiet hours"
        >
          <Switch checked={quietHoursEnabled} data-setting="voice-quiet-hours" onCheckedChange={setQuietHoursEnabled} />
        </SettingsRow>

        {quietHoursEnabled ? (
          <SettingsRow detail="Local time range (HH:MM) when unsolicited calls are blocked." icon={<BellIcon size={16} />} title="Quiet window">
            <div className="flex items-center gap-2">
              <Input
                aria-label="Quiet hours start"
                className="w-[108px] font-mono"
                type="time"
                value={quietHoursStart}
                onChange={(event) => {
                  setQuietHoursStart(event.target.value)
                }}
              />
              <span className="text-[12px] text-muted-foreground">to</span>
              <Input
                aria-label="Quiet hours end"
                className="w-[108px] font-mono"
                type="time"
                value={quietHoursEnd}
                onChange={(event) => {
                  setQuietHoursEnd(event.target.value)
                }}
              />
            </div>
          </SettingsRow>
        ) : null}

        <SettingsRow detail="Minimum seconds between unsolicited bot-initiated calls." icon={<GaugeIcon size={16} />} title="Default cooldown (seconds)">
          <Input
            aria-label="Default cooldown seconds"
            className="w-[110px] font-mono"
            min={0}
            type="number"
            value={defaultCooldownSecs}
            onChange={(event) => {
              setDefaultCooldownSecs(event.target.value)
            }}
          />
        </SettingsRow>

        <SettingsRow detail="Maximum call length before Mango ends the call automatically." icon={<GaugeIcon size={16} />} title="Max call duration (seconds)">
          <Input
            aria-label="Max call duration seconds"
            className="w-[110px] font-mono"
            min={30}
            type="number"
            value={maxCallDurationSecs}
            onChange={(event) => {
              setMaxCallDurationSecs(event.target.value)
            }}
          />
        </SettingsRow>
      </SettingsGroup>

      {error !== null ? (
        <p className="text-[12.5px] break-words text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {statusMessage !== null ? (
        <p className="flex items-center gap-1.5 text-[12.5px] text-emerald-400">
          <CheckIcon size={13} />
          {statusMessage}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button
          aria-busy={saving || undefined}
          data-voice-save=""
          disabled={saving}
          type="button"
          onClick={() => {
            void persist()
          }}
        >
          {saving ? <LoaderIcon animate loop size={13} /> : null}
          {saving ? "Saving…" : "Save voice settings"}
        </Button>
      </div>
    </div>
  )
}

export function VoiceSection() {
  const places = placesStore.use((state) => state.places)
  const connected = places.filter(isConnected)
  return (
    <div className="max-w-2xl" data-settings="voice">
      <SectionTitle
        detail="Configure two-way bot voice calls, TTS/STT providers, API keys in Mango Vault, and quiet hours."
        title="Voice"
      />
      {connected.length === 0 ? <p className="text-muted-foreground">No machine is connected.</p> : null}
      <div className="space-y-6">
        {connected.map((snapshot) => (
          <PlaceVoiceSettings key={snapshot.place} snapshot={snapshot} />
        ))}
      </div>
    </div>
  )
}
