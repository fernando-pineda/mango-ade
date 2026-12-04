import { useCallback, useEffect, useState } from "react"
import { Alert, Button, Dropdown, Icon, Input, Text, TimePicker, ToggleSwitch } from "rift-ds"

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
import type { PlaceSnapshot } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { openUpdatesSettings } from "@/state/compatibility"
import { placesStore } from "@/state/places"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"
import "./settings.css"

const TTS_LABELS: Record<VoiceProvider, string> = {
  "fish-audio": "Fish Audio",
  "eleven-labs": "ElevenLabs",
  mistral: "Mistral (Voxtral)",
}

const STT_OPTIONS: { value: SttProvider; label: string }[] = [
  { value: "auto", label: "Auto (match TTS provider)" },
  { value: "fish-audio", label: "Fish Audio ASR" },
  { value: "eleven-labs", label: "ElevenLabs Scribe" },
  { value: "open-ai", label: "OpenAI Whisper / Transcribe" },
  { value: "mistral", label: "Mistral Voxtral" },
]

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
        <Text className="settings-voice-error" role="alert" tone="error">
          {loadError}
        </Text>
      </SettingsGroup>
    )
  }

  if (loaded === null) {
    return (
      <SettingsGroup data-voice-settings={snapshot.place} title={snapshot.label}>
        <Text className="settings-voice-loading" tone="neutral">
          Loading voice settings…
        </Text>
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
          icon={
            <Text as="span" tone="warning">
              <Icon name="warning" size="500" tone="inherit" />
            </Text>
          }
          title="Voice calls not supported by this daemon"
        >
          <Button
            iconLeft="cloud_download"
            label="Open Updates"
            size="compact"
            variant="secondary"
            onClick={() => {
              openUpdatesSettings()
            }}
          />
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
    <div className="settings-voice-machine" data-voice-settings={snapshot.place}>
      {compatibilityWarning !== null ? (
        <Alert
          action={
            <Button
              iconLeft="cloud_download"
              label="Open Updates"
              size="compact"
              variant="secondary"
              onClick={() => {
                openUpdatesSettings()
              }}
            />
          }
          data-voice-compatibility-notice={snapshot.place}
          description={compatibilityWarning.message}
          role="status"
          size="compact"
          variant="warning"
        />
      ) : null}
      <SettingsGroup title={`${snapshot.label} · Providers`}>
        <SettingsRow
          detail="Allow bots with calling enabled to ring you and let you start live voice calls."
          icon={<Icon name="call" size="500" />}
          render={<label />}
          title="Enable bot voice calls"
        >
          <ToggleSwitch
            checked={enabled}
            data-setting="voice-enabled"
            label="Enable bot voice calls"
            showLabel={false}
            onCheckedChange={setEnabled}
          />
        </SettingsRow>

        <SettingsRow detail="Synthesizes bot speech during calls." icon={<Icon name="volume_up" size="500" />} title="Text-to-speech provider">
          <Dropdown
            aria-label="Text-to-speech provider"
            className="settings-width-180"
            options={[
              { value: "fish-audio", label: TTS_LABELS["fish-audio"] },
              { value: "eleven-labs", label: TTS_LABELS["eleven-labs"] },
              {
                value: "mistral",
                label: v1Compatibility ? "Mistral (Voxtral · update daemon)" : TTS_LABELS.mistral,
                disabled: v1Compatibility,
              },
            ]}
            size="compact"
            value={ttsProvider}
            onValueChange={(value) => {
              if (value === "fish-audio" || value === "eleven-labs" || value === "mistral") {
                setTtsProvider(value)
                setVoices([])
              }
            }}
          />
        </SettingsRow>

        <SettingsRow detail="Transcribes your voice during live calls." icon={<Icon name="mic" size="500" />} title="Speech-to-text provider">
          <Dropdown
            aria-label="Speech-to-text provider"
            className="settings-width-220"
            options={STT_OPTIONS}
            size="compact"
            value={sttProvider}
            onValueChange={(value) => {
              const next = STT_OPTIONS.find((option) => option.value === value)
              if (next) setSttProvider(next.value)
            }}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={`${snapshot.label} · API keys (Mango Vault)`}>
        <SettingsRow
          detail={loaded.hasFishApiKey ? "Saved in Mango Vault." : "Required for Fish Audio TTS / ASR."}
          icon={<Icon name="key" size="500" />}
          title="Fish Audio API key"
        >
          <Input
            aria-label="Fish Audio API key"
            className="settings-width-240"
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
          icon={<Icon name="key" size="500" />}
          title="ElevenLabs API key"
        >
          <Input
            aria-label="ElevenLabs API key"
            className="settings-width-240"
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
            icon={<Icon name="key" size="500" />}
            title="OpenAI API key"
          >
            <Input
              aria-label="OpenAI API key"
              className="settings-width-240"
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
          icon={<Icon name="key" size="500" />}
          title="Mistral API key"
        >
          <Input
            aria-label="Mistral API key"
            className="settings-width-240"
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
          icon={<Icon name="auto_awesome" size="500" />}
          title="Voice"
        >
          <div className="settings-voice-actions">
            {voices.length > 0 ? (
              <Dropdown
                aria-label="Voice preset"
                className="settings-width-180"
                options={[
                  { value: "__default__", label: "Provider default" },
                  ...voices.map((voice) => ({ value: voice.id, label: voice.name })),
                ]}
                placeholder={activeVoiceId}
                size="compact"
                value={activeVoiceId || "__default__"}
                onValueChange={(value) => {
                  setActiveVoiceId(value === "__default__" ? "" : value)
                }}
              />
            ) : null}
            <Input
              aria-label="Voice ID"
              className="settings-width-180"
              placeholder={voiceIdPlaceholder}
              value={activeVoiceId}
              onChange={(event) => {
                setActiveVoiceId(event.target.value)
              }}
            />
            <Button
              iconLeft="refresh"
              label="Load voices"
              loading={loadingVoices}
              size="compact"
              variant="secondary"
              onClick={() => {
                void handleLoadVoices()
              }}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          detail="Leave blank to use the provider default model."
          icon={<Icon name="layers" size="500" />}
          title="TTS model"
        >
          <Input
            aria-label="TTS model"
            className="settings-width-220"
            placeholder={modelPlaceholder}
            value={activeModel}
            onChange={(event) => {
              setActiveModel(event.target.value)
            }}
          />
        </SettingsRow>

        <SettingsRow
          detail="Synthesize and play a short sample sentence using the selected provider and voice."
          icon={<Icon name="volume_up" size="500" />}
          title="Test voice"
        >
          <Button
            data-voice-test=""
            disabled={saving}
            iconLeft="volume_up"
            label={testing ? "Testing…" : "Test voice"}
            loading={testing}
            size="compact"
            variant="secondary"
            onClick={() => {
              void handleTestVoice()
            }}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={`${snapshot.label} · Guardrails & quiet hours`}>
        <SettingsRow
          detail="Block unsolicited bot-initiated calls during quiet hours unless you explicitly asked the bot to call."
          icon={<Icon name="notifications" size="500" />}
          render={<label />}
          title="Quiet hours"
        >
          <ToggleSwitch
            checked={quietHoursEnabled}
            data-setting="voice-quiet-hours"
            label="Quiet hours"
            showLabel={false}
            onCheckedChange={setQuietHoursEnabled}
          />
        </SettingsRow>

        {quietHoursEnabled ? (
          <SettingsRow detail="Local time range (HH:MM) when unsolicited calls are blocked." icon={<Icon name="notifications" size="500" />} title="Quiet window">
            <div className="settings-inline">
              <TimePicker
                aria-label="Quiet hours start"
                hourFormat="24"
                maxTime="23:59"
                size="compact"
                stepMinutes={1}
                value={quietHoursStart}
                onValueChange={setQuietHoursStart}
              />
              <Text as="span" tier="caption" tone="neutral">
                to
              </Text>
              <TimePicker
                aria-label="Quiet hours end"
                hourFormat="24"
                maxTime="23:59"
                size="compact"
                stepMinutes={1}
                value={quietHoursEnd}
                onValueChange={setQuietHoursEnd}
              />
            </div>
          </SettingsRow>
        ) : null}

        <SettingsRow detail="Minimum seconds between unsolicited bot-initiated calls." icon={<Icon name="speed" size="500" />} title="Default cooldown (seconds)">
          <Input
            aria-label="Default cooldown seconds"
            className="settings-width-110"
            min={0}
            type="number"
            value={defaultCooldownSecs}
            onChange={(event) => {
              setDefaultCooldownSecs(event.target.value)
            }}
          />
        </SettingsRow>

        <SettingsRow detail="Maximum call length before Mango ends the call automatically." icon={<Icon name="speed" size="500" />} title="Max call duration (seconds)">
          <Input
            aria-label="Max call duration seconds"
            className="settings-width-110"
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
        <Text className="settings-wrap" role="alert" tier="paragraph-sm" tone="error">
          {error}
        </Text>
      ) : null}
      {statusMessage !== null ? (
        <Text className="settings-inline-snug" tier="paragraph-sm" tone="positive">
          <Icon name="check" size="500" tone="inherit" />
          {statusMessage}
        </Text>
      ) : null}

      <div className="settings-end">
        <Button
          data-voice-save=""
          label={saving ? "Saving…" : "Save voice settings"}
          loading={saving}
          onClick={() => {
            void persist()
          }}
        />
      </div>
    </div>
  )
}

export function VoiceSection() {
  const places = placesStore.use((state) => state.places)
  const connected = places.filter(isConnected)
  return (
    <div className="settings-section" data-settings="voice">
      <SectionTitle
        detail="Configure two-way bot voice calls, TTS/STT providers, API keys in Mango Vault, and quiet hours."
        title="Voice"
      />
      {connected.length === 0 ? <Text tone="neutral">No machine is connected.</Text> : null}
      <div className="settings-voice-machines">
        {connected.map((snapshot) => (
          <PlaceVoiceSettings key={snapshot.place} snapshot={snapshot} />
        ))}
      </div>
    </div>
  )
}
