import { useCallback, useEffect, useState } from "react"
import { Badge, Button, Dropdown, Icon, IconButton, Input, Kbd, Panel, ProgressBar, Spinner, Text, ToggleSwitch } from "rift-ds"

import {
  cancelDictationDownload,
  CLOUD_PROVIDER_DEFAULTS,
  deleteDictationModel,
  downloadDictationModel,
  formatBytes,
  formatHotkey,
  getDictationStatus,
  hotkeyEquals,
  hotkeyFromKeyboardEvent,
  MODIFIER_PRESETS,
  onDictationDownloadProgress,
  onDictationState,
  openDictationPermissionSettings,
  saveDictationConfig,
  testDictationCloud,
  triggerDictationTest,
  type CloudProvider,
  type DictationConfigPatch,
  type DictationEvent,
  type DictationStatus,
  type DownloadProgress,
  type HotkeySpec,
  type PermissionKind,
  type PermissionState,
} from "@/dictation/ipc"
import { report } from "@/lib/report"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

const IDLE_UNLOAD_OPTIONS = [
  { value: "60", label: "After 1 minute" },
  { value: "120", label: "After 2 minutes" },
  { value: "300", label: "After 5 minutes" },
  { value: "never", label: "Never" },
]

const LANGUAGE_OPTIONS = [
  { value: "auto", label: "Auto-detect" },
  { value: "en", label: "English" },
  { value: "es", label: "Spanish" },
  { value: "fr", label: "French" },
  { value: "de", label: "German" },
  { value: "pt", label: "Portuguese" },
  { value: "it", label: "Italian" },
  { value: "ja", label: "Japanese" },
  { value: "zh", label: "Chinese" },
]

const CLOUD_PROVIDERS = Object.keys(CLOUD_PROVIDER_DEFAULTS) as CloudProvider[]

const PROVIDER_OPTIONS = CLOUD_PROVIDERS.map((key) => ({ value: key, label: CLOUD_PROVIDER_DEFAULTS[key].label }))

const DEFAULT_DEVICE_VALUE = "__default__"

function toPatch(status: DictationStatus, overrides?: Partial<DictationConfigPatch>): DictationConfigPatch {
  const base: DictationConfigPatch = {
    enabled: status.config.enabled,
    hotkey: status.config.hotkey,
    engine: status.config.engine,
    localModel: status.config.localModel,
    idleUnloadSecs: status.config.idleUnloadSecs,
    cloud: {
      provider: status.config.cloud.provider,
      model: status.config.cloud.model,
      baseUrl: status.config.cloud.baseUrl,
      apiKey: null,
      clearApiKey: false,
      language: status.config.cloud.language,
    },
    autoPaste: status.config.autoPaste,
    showOverlay: status.config.showOverlay,
    inputDevice: status.config.inputDevice,
  }
  return { ...base, ...overrides }
}

function idleUnloadToValue(secs: number | null): string {
  if (secs === null) return "never"
  if (secs === 60 || secs === 120 || secs === 300) return String(secs)
  return "120"
}

function valueToIdleUnload(value: string): number | null {
  if (value === "never") return null
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 120
}

function permissionBadge(state: PermissionState): { label: string; variant: "positive" | "error" | "neutral" } {
  switch (state) {
    case "granted":
      return { label: "Granted", variant: "positive" }
    case "denied":
      return { label: "Required", variant: "error" }
    case "notDetermined":
      return { label: "Not set", variant: "neutral" }
    default:
      return { label: "Unknown", variant: "neutral" }
  }
}

export function DictationSection({ initialStatus }: { initialStatus?: DictationStatus }) {
  const [status, setStatus] = useState<DictationStatus | null>(initialStatus ?? null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [recordingHotkey, setRecordingHotkey] = useState(false)
  const [progress, setProgress] = useState<DownloadProgress | null>(null)
  const [lastEvent, setLastEvent] = useState<DictationEvent | null>(null)

  const [cloudModel, setCloudModel] = useState(initialStatus?.config.cloud.model ?? CLOUD_PROVIDER_DEFAULTS.groq.model)
  const [cloudBaseUrl, setCloudBaseUrl] = useState(initialStatus?.config.cloud.baseUrl ?? "")
  const [cloudApiKey, setCloudApiKey] = useState("")
  const [showApiKey, setShowApiKey] = useState(false)
  const [testingCloud, setTestingCloud] = useState(false)
  const [cloudResult, setCloudResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [testingMic, setTestingMic] = useState(false)
  const [micError, setMicError] = useState<string | null>(null)

  const syncFromStatus = useCallback((next: DictationStatus) => {
    setStatus(next)
    setCloudModel(next.config.cloud.model)
    setCloudBaseUrl(next.config.cloud.baseUrl)
    setLoadError(null)
  }, [])

  const reload = useCallback(() => {
    getDictationStatus()
      .then(syncFromStatus)
      .catch((error: unknown) => {
        setLoadError(error instanceof Error ? error.message : String(error))
      })
  }, [syncFromStatus])

  useEffect(() => {
    if (initialStatus) return
    reload()
  }, [initialStatus, reload])

  useEffect(() => {
    if (initialStatus) return
    let active = true
    let unlistenState: (() => void) | null = null
    let unlistenProgress: (() => void) | null = null

    onDictationState((event) => {
      if (!active) return
      setLastEvent(event)
      setStatus((prev) => (prev ? { ...prev, phase: event.phase } : prev))
    })
      .then((fn) => {
        if (active) unlistenState = fn
        else fn()
      })
      .catch(report)

    onDictationDownloadProgress((nextProgress) => {
      if (!active) return
      setProgress(nextProgress)
      if (nextProgress.state === "completed" || nextProgress.state === "cancelled" || nextProgress.state === "error") {
        reload()
      }
    })
      .then((fn) => {
        if (active) unlistenProgress = fn
        else fn()
      })
      .catch(report)

    return () => {
      active = false
      unlistenState?.()
      unlistenProgress?.()
    }
  }, [initialStatus, reload])

  const commitPatch = useCallback(
    (patch: DictationConfigPatch, clearKeyDraft = false) => {
      setSaving(true)
      saveDictationConfig(patch)
        .then((next) => {
          syncFromStatus(next)
          if (clearKeyDraft) setCloudApiKey("")
        })
        .catch(report)
        .finally(() => {
          setSaving(false)
        })
    },
    [syncFromStatus],
  )

  useEffect(() => {
    if (!recordingHotkey || !status) return
    const handleKeyDown = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      if (event.code === "Escape") {
        setRecordingHotkey(false)
        return
      }
      const captured = hotkeyFromKeyboardEvent(event)
      if (!captured) return
      setRecordingHotkey(false)
      commitPatch(toPatch(status, { hotkey: captured }))
    }
    window.addEventListener("keydown", handleKeyDown, { capture: true })
    return () => {
      window.removeEventListener("keydown", handleKeyDown, { capture: true })
    }
  }, [recordingHotkey, status, commitPatch])

  if (loadError && !status) {
    return (
      <div className="max-w-2xl">
        <SectionTitle
          detail="System-wide speech-to-text with push-to-talk, double-tap hands-free lock, and instant auto-paste."
          title="Dictation"
        />
        <Text tone="error">{loadError}</Text>
      </div>
    )
  }

  if (!status) {
    return (
      <div className="max-w-2xl">
        <SectionTitle
          detail="System-wide speech-to-text with push-to-talk, double-tap hands-free lock, and instant auto-paste."
          title="Dictation"
        />
        <div className="flex items-center gap-2">
          <Spinner size="sm" tone="neutral" />
          <Text tone="neutral">Loading dictation settings…</Text>
        </div>
      </div>
    )
  }
  const { config, model, permissions, inputDevices, phase, hotkeyError } = status
  const isDownloading = model.downloading || progress?.state === "downloading"
  const isListeningTest = phase === "listening" || phase === "locked"
  const activeCustomHotkey =
    config.hotkey.kind === "combo" ||
    !MODIFIER_PRESETS.some((preset) => hotkeyEquals(config.hotkey, { kind: "modifier", key: preset.key }))

  const updateHotkey = (hotkey: HotkeySpec) => {
    setRecordingHotkey(false)
    commitPatch(toPatch(status, { hotkey }))
  }

  const saveCloudFields = (overrides?: Partial<DictationConfigPatch["cloud"]>) => {
    const base = toPatch(status)
    const nextCloud: DictationConfigPatch["cloud"] = {
      ...base.cloud,
      model: cloudModel.trim(),
      baseUrl: cloudBaseUrl.trim(),
      apiKey: cloudApiKey.trim() ? cloudApiKey.trim() : null,
      ...overrides,
    }
    setCloudResult(null)
    commitPatch({ ...base, cloud: nextCloud }, Boolean(cloudApiKey.trim() || overrides?.clearApiKey))
  }

  const handleProviderChange = (provider: CloudProvider) => {
    const prevDefault = CLOUD_PROVIDER_DEFAULTS[config.cloud.provider].model
    const nextDefault = CLOUD_PROVIDER_DEFAULTS[provider].model
    const nextModel = cloudModel.trim() === "" || cloudModel.trim() === prevDefault ? nextDefault : cloudModel.trim()
    setCloudModel(nextModel)
    setCloudResult(null)
    const base = toPatch(status)
    commitPatch({
      ...base,
      cloud: {
        ...base.cloud,
        provider,
        model: nextModel,
        baseUrl: provider === "custom" ? cloudBaseUrl.trim() : "",
      },
    })
  }

  const handleTestCloud = () => {
    setTestingCloud(true)
    setCloudResult(null)
    const base = toPatch(status)
    testDictationCloud({
      ...base.cloud,
      model: cloudModel.trim(),
      baseUrl: cloudBaseUrl.trim(),
      apiKey: cloudApiKey.trim() ? cloudApiKey.trim() : null,
    })
      .then((message) => {
        setCloudResult({ ok: true, text: message })
      })
      .catch((error: unknown) => {
        setCloudResult({ ok: false, text: error instanceof Error ? error.message : String(error) })
      })
      .finally(() => {
        setTestingCloud(false)
      })
  }

  const handleTestDictation = () => {
    setTestingMic(true)
    setMicError(null)
    triggerDictationTest()
      .then((nextPhase) => {
        setStatus((prev) => (prev ? { ...prev, phase: nextPhase } : prev))
      })
      .catch((error: unknown) => {
        setMicError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        setTestingMic(false)
      })
  }

  const openPermission = (kind: PermissionKind) => {
    openDictationPermissionSettings(kind).catch(report)
  }

  const cloudDirty =
    cloudModel.trim() !== config.cloud.model ||
    cloudBaseUrl.trim() !== config.cloud.baseUrl ||
    cloudApiKey.trim().length > 0

  const modelStatusBadge = model.loaded
    ? { label: "Loaded in RAM", variant: "positive" as const }
    : isDownloading
      ? { label: "Downloading", variant: "info" as const }
      : model.downloaded
        ? { label: "Ready", variant: "neutral" as const }
        : { label: "Not downloaded", variant: "neutral" as const }

  const languageSelectValue = config.cloud.language ?? "auto"
  const deviceOptions = [
    { value: DEFAULT_DEVICE_VALUE, label: "System default" },
    ...inputDevices.map((device) => ({
      value: device.id,
      label: device.isDefault ? `${device.name} (Default)` : device.name,
    })),
  ]

  return (
    <div className="max-w-2xl" data-dictation-section="">
      <SectionTitle
        detail="System-wide speech-to-text with push-to-talk, double-tap hands-free lock, and instant auto-paste."
        title="Dictation"
      />

      <SettingsGroup title="Enable & hotkey">
        <SettingsRow
          detail="Listen for the global shortcut across macOS apps without stealing focus."
          icon={<Icon name="mic" size="500" />}
          render={<label />}
          title="Enable dictation"
        >
          <ToggleSwitch
            checked={config.enabled}
            data-dictation-enabled=""
            disabled={saving}
            label="Enable dictation"
            showLabel={false}
            onCheckedChange={(checked) => {
              commitPatch(toPatch(status, { enabled: checked }))
            }}
          />
        </SettingsRow>

        <SettingsRow
          detail="Hold to speak, release to paste. Double-tap to lock hands-free, tap once to finish. Press Esc to cancel."
          footer={
            <div className="flex w-full flex-col gap-2">
              <div className="flex flex-wrap items-center gap-1.5" data-hotkey-presets="">
                {MODIFIER_PRESETS.map((preset) => {
                  const selected = hotkeyEquals(config.hotkey, { kind: "modifier", key: preset.key })
                  return (
                    <Button
                      key={preset.key}
                      data-hotkey-preset={preset.key}
                      label={preset.label}
                      size="compact"
                      variant={selected ? "primary" : "secondary"}
                      onClick={() => {
                        updateHotkey({ kind: "modifier", key: preset.key })
                      }}
                    />
                  )
                })}
                <Button
                  data-hotkey-record=""
                  label={
                    recordingHotkey
                      ? "Press shortcut… (Esc to cancel)"
                      : activeCustomHotkey
                        ? `Custom: ${formatHotkey(config.hotkey)}`
                        : "Record shortcut"
                  }
                  size="compact"
                  tone={recordingHotkey || activeCustomHotkey ? "neutral" : "default"}
                  variant={recordingHotkey || activeCustomHotkey ? "primary" : "secondary"}
                  onClick={() => {
                    setRecordingHotkey((prev) => !prev)
                  }}
                />
              </div>
              {hotkeyError ? (
                <Text className="flex items-center gap-1.5" tier="caption" tone="warning">
                  <Icon name="warning" size="500" tone="inherit" />
                  {hotkeyError}
                </Text>
              ) : null}
            </div>
          }
          icon={<Icon name="key" size="500" />}
          title="Global hotkey"
        >
          <Kbd>{formatHotkey(config.hotkey)}</Kbd>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="Transcription engine">
        <div className="mb-3 flex items-center gap-1.5" data-engine-toggle="" role="radiogroup">
          <Button
            aria-checked={config.engine === "local"}
            data-engine="local"
            iconLeft="auto_awesome"
            label="Local (Open Weights)"
            role="radio"
            size="compact"
            variant={config.engine === "local" ? "primary" : "secondary"}
            onClick={() => {
              commitPatch(toPatch(status, { engine: "local" }))
            }}
          />
          <Button
            aria-checked={config.engine === "cloud"}
            data-engine="cloud"
            iconLeft="public"
            label="Cloud Provider"
            role="radio"
            size="compact"
            variant={config.engine === "cloud" ? "primary" : "secondary"}
            onClick={() => {
              commitPatch(toPatch(status, { engine: "cloud" }))
            }}
          />
        </div>

        {config.engine === "local" ? (
          <>
            <Panel bordered className="mb-2" data-local-model-card="" padding="compact">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <Text as="span" weight="emphasis">
                      {model.name}
                    </Text>
                    <Badge data-model-status="" {...modelStatusBadge} />
                  </div>
                  <Text className="mt-1" tier="caption" tone="neutral">
                    Multilingual open-weight ONNX model (25 languages including English and Spanish) with automatic
                    punctuation and capitalization.{" "}
                    {model.downloaded
                      ? `${formatBytes(model.diskBytes)} on disk.`
                      : `~${formatBytes(model.approxTotalBytes)} download.`}
                  </Text>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {isDownloading ? (
                    <Button
                      iconLeft="close"
                      label="Cancel"
                      size="compact"
                      variant="secondary"
                      onClick={() => {
                        cancelDictationDownload().catch(report)
                      }}
                    />
                  ) : model.downloaded ? (
                    <Button
                      iconLeft="delete"
                      label="Delete"
                      size="compact"
                      variant="secondary"
                      onClick={() => {
                        deleteDictationModel().then(syncFromStatus).catch(report)
                      }}
                    />
                  ) : (
                    <Button
                      data-download-model=""
                      iconLeft="download"
                      label="Download"
                      size="compact"
                      onClick={() => {
                        setProgress({
                          modelId: model.id,
                          state: "downloading",
                          downloadedBytes: 0,
                          totalBytes: model.approxTotalBytes,
                          percent: 0,
                          currentFile: null,
                          error: null,
                        })
                        downloadDictationModel().catch(report)
                      }}
                    />
                  )}
                </div>
              </div>

              {isDownloading && progress ? (
                <div className="flex flex-col gap-1.5" data-download-progress="">
                  <ProgressBar aria-label="Model download" size="compact" value={Math.round(progress.percent)} />
                  <div className="flex items-center justify-between gap-2">
                    <Text truncate as="span" tier="caption" tone="neutral">
                      {progress.currentFile ? `Downloading ${progress.currentFile}` : "Preparing download…"}
                    </Text>
                    <Text numeric as="span" className="shrink-0" tier="caption" tone="neutral">
                      {Math.round(progress.percent)}% · {formatBytes(progress.downloadedBytes)} /{" "}
                      {formatBytes(progress.totalBytes)}
                    </Text>
                  </div>
                </div>
              ) : null}

              {progress?.state === "error" && progress.error ? (
                <Text tier="caption" tone="error">
                  {progress.error}
                </Text>
              ) : null}
            </Panel>

            <SettingsRow
              detail="Automatically free model weights from RAM when dictation is idle."
              icon={<Icon name="cloud_download" size="500" />}
              title="Unload from memory"
            >
              <Dropdown
                aria-label="Unload from memory"
                className="w-44"
                data-idle-unload=""
                options={IDLE_UNLOAD_OPTIONS}
                size="compact"
                value={idleUnloadToValue(config.idleUnloadSecs)}
                onValueChange={(value) => {
                  commitPatch(toPatch(status, { idleUnloadSecs: valueToIdleUnload(value) }))
                }}
              />
            </SettingsRow>
          </>
        ) : (
          <Panel bordered data-cloud-panel="" padding="compact">
            <div className="grid gap-3 sm:grid-cols-2">
              <Dropdown
                data-cloud-provider=""
                label="Provider"
                options={PROVIDER_OPTIONS}
                size="compact"
                value={config.cloud.provider}
                onValueChange={(value) => {
                  const provider = CLOUD_PROVIDERS.find((key) => key === value)
                  if (provider) handleProviderChange(provider)
                }}
              />

              <Input
                label="Model"
                name="cloudModel"
                placeholder={CLOUD_PROVIDER_DEFAULTS[config.cloud.provider].model}
                size="compact"
                value={cloudModel}
                onValueChange={setCloudModel}
              />
            </div>

            {config.cloud.provider === "custom" ? (
              <Input
                label="Base URL"
                name="cloudBaseUrl"
                placeholder={CLOUD_PROVIDER_DEFAULTS.custom.placeholderUrl}
                size="compact"
                value={cloudBaseUrl}
                onValueChange={setCloudBaseUrl}
              />
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Text as="label" htmlFor="cloudApiKey" tier="caption" tone="neutral">
                    API key
                  </Text>
                  {config.cloud.hasApiKey ? (
                    <Badge
                      data-api-key-saved=""
                      label={config.cloud.apiKeyHint ? `Saved (${config.cloud.apiKeyHint})` : "Saved"}
                      variant="positive"
                    />
                  ) : null}
                </div>
                <Input
                  action={
                    <IconButton
                      icon={showApiKey ? "visibility_off" : "visibility"}
                      label={showApiKey ? "Hide API key" : "Show API key"}
                      size="compact"
                      variant="tertiary"
                      onClick={() => {
                        setShowApiKey((prev) => !prev)
                      }}
                    />
                  }
                  autoComplete="off"
                  name="cloudApiKey"
                  placeholder={config.cloud.hasApiKey ? "Enter new key to replace" : "Paste provider API key"}
                  size="compact"
                  type={showApiKey ? "text" : "password"}
                  value={cloudApiKey}
                  onValueChange={setCloudApiKey}
                />
              </div>

              <Dropdown
                data-cloud-language=""
                label="Language"
                options={LANGUAGE_OPTIONS}
                placeholder={languageSelectValue}
                size="compact"
                value={languageSelectValue}
                onValueChange={(value) => {
                  saveCloudFields({ language: value === "auto" ? null : value })
                }}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                disabled={saving || !cloudDirty}
                label="Save cloud settings"
                size="compact"
                onClick={() => {
                  saveCloudFields()
                }}
              />
              <Button
                data-test-cloud=""
                disabled={!config.cloud.hasApiKey && !cloudApiKey.trim()}
                iconLeft="check"
                label={testingCloud ? "Testing…" : "Test"}
                loading={testingCloud}
                size="compact"
                variant="secondary"
                onClick={handleTestCloud}
              />
              {config.cloud.hasApiKey ? (
                <Button
                  disabled={saving}
                  label="Clear key"
                  size="compact"
                  variant="tertiary"
                  onClick={() => {
                    saveCloudFields({ clearApiKey: true, apiKey: null })
                  }}
                />
              ) : null}
              {cloudResult ? (
                <Text as="span" tier="caption" tone={cloudResult.ok ? "positive" : "error"}>
                  {cloudResult.text}
                </Text>
              ) : null}
            </div>
          </Panel>
        )}
      </SettingsGroup>

      <SettingsGroup title="Output & audio">
        <SettingsRow
          detail="Always copies transcripts to the system clipboard. When enabled, also pastes at the active cursor."
          icon={<Icon name="content_copy" size="500" />}
          render={<label />}
          title="Auto-paste at cursor"
        >
          <ToggleSwitch
            checked={config.autoPaste}
            data-auto-paste=""
            disabled={saving}
            label="Auto-paste at cursor"
            showLabel={false}
            onCheckedChange={(checked) => {
              commitPatch(toPatch(status, { autoPaste: checked }))
            }}
          />
        </SettingsRow>

        <SettingsRow
          detail="Show a compact floating pill at the bottom of your active display while dictating."
          icon={<Icon name="layers" size="500" />}
          render={<label />}
          title="Floating indicator"
        >
          <ToggleSwitch
            checked={config.showOverlay}
            data-show-overlay=""
            disabled={saving}
            label="Floating indicator"
            showLabel={false}
            onCheckedChange={(checked) => {
              commitPatch(toPatch(status, { showOverlay: checked }))
            }}
          />
        </SettingsRow>

        <SettingsRow detail="Input microphone used for dictation capture." icon={<Icon name="mic" size="500" />} title="Microphone">
          <Dropdown
            aria-label="Microphone"
            className="w-52"
            data-input-device=""
            options={deviceOptions}
            placeholder="System default"
            size="compact"
            value={config.inputDevice ?? DEFAULT_DEVICE_VALUE}
            onValueChange={(value) => {
              commitPatch(toPatch(status, { inputDevice: value === DEFAULT_DEVICE_VALUE ? null : value }))
            }}
          />
        </SettingsRow>

        <SettingsRow
          detail={
            micError ??
            (lastEvent?.phase === "pasted" && lastEvent.text
              ? `Last transcript: "${lastEvent.text}"`
              : lastEvent?.phase === "error" && lastEvent.error
                ? lastEvent.error
                : "Record a quick sample to verify your microphone and transcription engine.")
          }
          icon={<Icon name={isListeningTest ? "stop" : "play_arrow"} size="500" />}
          title="Test dictation"
        >
          <Button
            data-test-dictation=""
            disabled={testingMic}
            iconLeft={isListeningTest ? "stop" : "play_arrow"}
            label={phase === "transcribing" ? "Transcribing…" : isListeningTest ? "Stop & transcribe" : "Start test"}
            loading={phase === "transcribing"}
            size="compact"
            tone={isListeningTest ? "destructive" : "default"}
            variant="secondary"
            onClick={handleTestDictation}
          />
        </SettingsRow>
      </SettingsGroup>

      {permissions.supported ? (
        <SettingsGroup data-macos-permissions="" title="macOS permissions">
          <SettingsRow
            detail="Required to capture speech from your microphone."
            icon={<Icon name="mic" size="500" />}
            title="Microphone"
          >
            <div className="flex items-center gap-2">
              <Badge {...permissionBadge(permissions.microphone)} />
              <Button
                iconLeft="settings"
                label="Open Settings"
                size="compact"
                variant="secondary"
                onClick={() => {
                  openPermission("microphone")
                }}
              />
            </div>
          </SettingsRow>

          <SettingsRow
            detail="Required to auto-paste transcripts into the active application."
            icon={<Icon name="content_copy" size="500" />}
            title="Accessibility"
          >
            <div className="flex items-center gap-2">
              <Badge {...permissionBadge(permissions.accessibility)} />
              <Button
                iconLeft="settings"
                label="Open Settings"
                size="compact"
                variant="secondary"
                onClick={() => {
                  openPermission("accessibility")
                }}
              />
            </div>
          </SettingsRow>

          <SettingsRow
            detail="Required to detect the global shortcut while using other apps."
            icon={<Icon name="key" size="500" />}
            title="Input Monitoring"
          >
            <div className="flex items-center gap-2">
              <Badge {...permissionBadge(permissions.inputMonitoring)} />
              <Button
                iconLeft="settings"
                label="Open Settings"
                size="compact"
                variant="secondary"
                onClick={() => {
                  openPermission("inputMonitoring")
                }}
              />
            </div>
          </SettingsRow>

          <div className="mt-2">
            <Button iconLeft="refresh" label="Refresh permissions" size="compact" variant="tertiary" onClick={reload} />
          </div>
        </SettingsGroup>
      ) : null}
    </div>
  )
}
