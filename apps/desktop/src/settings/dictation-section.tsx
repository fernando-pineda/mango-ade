import { useCallback, useEffect, useState } from "react"

import { CheckIcon } from "@/components/animate-ui/icons/check"
import { CloudDownloadIcon } from "@/components/animate-ui/icons/cloud-download"
import { CopyIcon } from "@/components/animate-ui/icons/copy"
import { DownloadIcon } from "@/components/animate-ui/icons/download"
import { EyeIcon } from "@/components/animate-ui/icons/eye"
import { EyeOffIcon } from "@/components/animate-ui/icons/eye-off"
import { GlobeIcon } from "@/components/animate-ui/icons/globe"
import { KeyIcon } from "@/components/animate-ui/icons/key"
import { LayersIcon } from "@/components/animate-ui/icons/layers"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { MicIcon } from "@/components/animate-ui/icons/mic"
import { PlayIcon } from "@/components/animate-ui/icons/play"
import { RefreshCwIcon } from "@/components/animate-ui/icons/refresh-cw"
import { SettingsIcon } from "@/components/animate-ui/icons/settings"
import { SparklesIcon } from "@/components/animate-ui/icons/sparkles"
import { SquareIcon } from "@/components/animate-ui/icons/square"
import { Trash2Icon } from "@/components/animate-ui/icons/trash-2"
import { TriangleAlertIcon } from "@/components/animate-ui/icons/triangle-alert"
import { XIcon } from "@/components/animate-ui/icons/x"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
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
] as const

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
] as const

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

function permissionBadge(state: PermissionState): { label: string; variant: "default" | "secondary" | "destructive" | "outline" } {
  switch (state) {
    case "granted":
      return { label: "Granted", variant: "secondary" }
    case "denied":
      return { label: "Required", variant: "destructive" }
    case "notDetermined":
      return { label: "Not set", variant: "outline" }
    default:
      return { label: "Unknown", variant: "outline" }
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
        <p className="text-destructive">{loadError}</p>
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
        <div className="flex items-center gap-2 text-muted-foreground">
          <LoaderIcon animate loop size={14} />
          Loading dictation settings…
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
    ? { label: "Loaded in RAM", variant: "default" as const }
    : isDownloading
      ? { label: "Downloading", variant: "outline" as const }
      : model.downloaded
        ? { label: "Ready", variant: "secondary" as const }
        : { label: "Not downloaded", variant: "outline" as const }

  const idleSelectValue = idleUnloadToValue(config.idleUnloadSecs)
  const idleSelectLabel =
    IDLE_UNLOAD_OPTIONS.find((option) => option.value === idleSelectValue)?.label ?? "After 2 minutes"
  const providerLabel = CLOUD_PROVIDER_DEFAULTS[config.cloud.provider].label
  const languageSelectValue = config.cloud.language ?? "auto"
  const languageSelectLabel =
    LANGUAGE_OPTIONS.find((option) => option.value === languageSelectValue)?.label ?? languageSelectValue
  const deviceSelectValue = config.inputDevice ?? DEFAULT_DEVICE_VALUE
  const selectedDevice = inputDevices.find((device) => device.id === deviceSelectValue)
  const deviceSelectLabel = selectedDevice
    ? selectedDevice.isDefault
      ? `${selectedDevice.name} (Default)`
      : selectedDevice.name
    : "System default"

  return (
    <div className="max-w-2xl" data-dictation-section="">
      <SectionTitle
        detail="System-wide speech-to-text with push-to-talk, double-tap hands-free lock, and instant auto-paste."
        title="Dictation"
      />

      <SettingsGroup title="Enable & hotkey">
        <SettingsRow
          detail="Listen for the global shortcut across macOS apps without stealing focus."
          icon={<MicIcon size={16} />}
          render={<label />}
          title="Enable dictation"
        >
          <Switch
            checked={config.enabled}
            data-dictation-enabled=""
            disabled={saving}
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
                      size="sm"
                      type="button"
                      variant={selected ? "default" : "outline"}
                      onClick={() => {
                        updateHotkey({ kind: "modifier", key: preset.key })
                      }}
                    >
                      {preset.label}
                    </Button>
                  )
                })}
                <Button
                  data-hotkey-record=""
                  size="sm"
                  type="button"
                  variant={recordingHotkey || activeCustomHotkey ? "secondary" : "outline"}
                  onClick={() => {
                    setRecordingHotkey((prev) => !prev)
                  }}
                >
                  {recordingHotkey
                    ? "Press shortcut… (Esc to cancel)"
                    : activeCustomHotkey
                      ? `Custom: ${formatHotkey(config.hotkey)}`
                      : "Record shortcut"}
                </Button>
              </div>
              {hotkeyError ? (
                <div className="flex items-center gap-1.5 text-[12px] text-amber-400">
                  <TriangleAlertIcon size={13} />
                  <span>{hotkeyError}</span>
                </div>
              ) : null}
            </div>
          }
          icon={<KeyIcon size={16} />}
          title="Global hotkey"
        >
          <Badge variant="outline">{formatHotkey(config.hotkey)}</Badge>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="Transcription engine">
        <div className="mb-3 flex items-center gap-1.5" data-engine-toggle="" role="radiogroup">
          <Button
            aria-checked={config.engine === "local"}
            data-engine="local"
            role="radio"
            size="sm"
            type="button"
            variant={config.engine === "local" ? "default" : "outline"}
            onClick={() => {
              commitPatch(toPatch(status, { engine: "local" }))
            }}
          >
            <SparklesIcon size={13} />
            Local (Open Weights)
          </Button>
          <Button
            aria-checked={config.engine === "cloud"}
            data-engine="cloud"
            role="radio"
            size="sm"
            type="button"
            variant={config.engine === "cloud" ? "default" : "outline"}
            onClick={() => {
              commitPatch(toPatch(status, { engine: "cloud" }))
            }}
          >
            <GlobeIcon size={13} />
            Cloud Provider
          </Button>
        </div>

        {config.engine === "local" ? (
          <>
            <div className="mb-2 rounded-lg border border-border/80 bg-card/60 p-3.5" data-local-model-card="">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-medium">{model.name}</span>
                    <Badge data-model-status="" variant={modelStatusBadge.variant}>
                      {modelStatusBadge.label}
                    </Badge>
                  </div>
                  <p className="mt-1 text-[12px] text-muted-foreground">
                    Multilingual open-weight ONNX model (25 languages including English and Spanish) with automatic
                    punctuation and capitalization.{" "}
                    {model.downloaded
                      ? `${formatBytes(model.diskBytes)} on disk.`
                      : `~${formatBytes(model.approxTotalBytes)} download.`}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {isDownloading ? (
                    <Button
                      size="sm"
                      type="button"
                      variant="outline"
                      onClick={() => {
                        cancelDictationDownload().catch(report)
                      }}
                    >
                      <XIcon size={13} />
                      Cancel
                    </Button>
                  ) : model.downloaded ? (
                    <Button
                      size="sm"
                      type="button"
                      variant="outline"
                      onClick={() => {
                        deleteDictationModel().then(syncFromStatus).catch(report)
                      }}
                    >
                      <Trash2Icon size={13} />
                      Delete
                    </Button>
                  ) : (
                    <Button
                      data-download-model=""
                      size="sm"
                      type="button"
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
                    >
                      <DownloadIcon size={13} />
                      Download
                    </Button>
                  )}
                </div>
              </div>

              {isDownloading && progress ? (
                <div className="mt-3 flex flex-col gap-1.5" data-download-progress="">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary transition-[width] duration-150"
                      style={{ width: `${String(Math.round(progress.percent))}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span className="truncate">
                      {progress.currentFile ? `Downloading ${progress.currentFile}` : "Preparing download…"}
                    </span>
                    <span className="shrink-0 tabular-nums">
                      {Math.round(progress.percent)}% · {formatBytes(progress.downloadedBytes)} /{" "}
                      {formatBytes(progress.totalBytes)}
                    </span>
                  </div>
                </div>
              ) : null}

              {progress?.state === "error" && progress.error ? (
                <p className="mt-2 text-[12px] text-destructive">{progress.error}</p>
              ) : null}
            </div>

            <SettingsRow
              detail="Automatically free model weights from RAM when dictation is idle."
              icon={<CloudDownloadIcon size={16} />}
              title="Unload from memory"
            >
              <Select
                value={idleSelectValue}
                onValueChange={(value) => {
                  if (!value) return
                  commitPatch(toPatch(status, { idleUnloadSecs: valueToIdleUnload(value) }))
                }}
              >
                <SelectTrigger className="h-8 w-44 text-[12px]" data-idle-unload="">
                  <SelectValue>{idleSelectLabel}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {IDLE_UNLOAD_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingsRow>
          </>
        ) : (
          <div className="flex flex-col gap-3 rounded-lg border border-border/80 bg-card/60 p-3.5" data-cloud-panel="">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5">
                <span className="text-[12px] text-muted-foreground">Provider</span>
                <Select
                  value={config.cloud.provider}
                  onValueChange={(value) => {
                    if (!value) return
                    handleProviderChange(value)
                  }}
                >
                  <SelectTrigger className="h-8 text-[12px]" data-cloud-provider="">
                    <SelectValue>{providerLabel}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(CLOUD_PROVIDER_DEFAULTS) as CloudProvider[]).map((key) => (
                      <SelectItem key={key} value={key}>
                        {CLOUD_PROVIDER_DEFAULTS[key].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-[12px] text-muted-foreground">Model</span>
                <Input
                  name="cloudModel"
                  placeholder={CLOUD_PROVIDER_DEFAULTS[config.cloud.provider].model}
                  value={cloudModel}
                  onChange={(event) => {
                    setCloudModel(event.target.value)
                  }}
                />
              </label>
            </div>

            {config.cloud.provider === "custom" ? (
              <label className="flex flex-col gap-1.5">
                <span className="text-[12px] text-muted-foreground">Base URL</span>
                <Input
                  name="cloudBaseUrl"
                  placeholder={CLOUD_PROVIDER_DEFAULTS.custom.placeholderUrl}
                  value={cloudBaseUrl}
                  onChange={(event) => {
                    setCloudBaseUrl(event.target.value)
                  }}
                />
              </label>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] text-muted-foreground">API key</span>
                  {config.cloud.hasApiKey ? (
                    <Badge data-api-key-saved="" variant="secondary">
                      Saved {config.cloud.apiKeyHint ? `(${config.cloud.apiKeyHint})` : ""}
                    </Badge>
                  ) : null}
                </div>
                <InputGroup>
                  <InputGroupInput
                    autoComplete="off"
                    name="cloudApiKey"
                    placeholder={config.cloud.hasApiKey ? "Enter new key to replace" : "Paste provider API key"}
                    type={showApiKey ? "text" : "password"}
                    value={cloudApiKey}
                    onChange={(event) => {
                      setCloudApiKey(event.target.value)
                    }}
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      aria-label={showApiKey ? "Hide API key" : "Show API key"}
                      size="icon-xs"
                      type="button"
                      onClick={() => {
                        setShowApiKey((prev) => !prev)
                      }}
                    >
                      {showApiKey ? <EyeOffIcon size={13} /> : <EyeIcon size={13} />}
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
              </div>

              <label className="flex flex-col gap-1.5">
                <span className="text-[12px] text-muted-foreground">Language</span>
                <Select
                  value={languageSelectValue}
                  onValueChange={(value) => {
                    if (!value) return
                    saveCloudFields({ language: value === "auto" ? null : value })
                  }}
                >
                  <SelectTrigger className="h-8 text-[12px]" data-cloud-language="">
                    <SelectValue>{languageSelectLabel}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {LANGUAGE_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                disabled={saving || !cloudDirty}
                size="sm"
                type="button"
                onClick={() => {
                  saveCloudFields()
                }}
              >
                Save cloud settings
              </Button>
              <Button
                data-test-cloud=""
                disabled={testingCloud || (!config.cloud.hasApiKey && !cloudApiKey.trim())}
                size="sm"
                type="button"
                variant="outline"
                onClick={handleTestCloud}
              >
                {testingCloud ? <LoaderIcon animate loop size={13} /> : <CheckIcon size={13} />}
                {testingCloud ? "Testing…" : "Test"}
              </Button>
              {config.cloud.hasApiKey ? (
                <Button
                  disabled={saving}
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    saveCloudFields({ clearApiKey: true, apiKey: null })
                  }}
                >
                  Clear key
                </Button>
              ) : null}
              {cloudResult ? (
                <span className={cloudResult.ok ? "text-[12px] text-emerald-400" : "text-[12px] text-destructive"}>
                  {cloudResult.text}
                </span>
              ) : null}
            </div>
          </div>
        )}
      </SettingsGroup>

      <SettingsGroup title="Output & audio">
        <SettingsRow
          detail="Always copies transcripts to the system clipboard. When enabled, also pastes at the active cursor."
          icon={<CopyIcon size={16} />}
          render={<label />}
          title="Auto-paste at cursor"
        >
          <Switch
            checked={config.autoPaste}
            data-auto-paste=""
            disabled={saving}
            onCheckedChange={(checked) => {
              commitPatch(toPatch(status, { autoPaste: checked }))
            }}
          />
        </SettingsRow>

        <SettingsRow
          detail="Show a compact floating pill at the bottom of your active display while dictating."
          icon={<LayersIcon size={16} />}
          render={<label />}
          title="Floating indicator"
        >
          <Switch
            checked={config.showOverlay}
            data-show-overlay=""
            disabled={saving}
            onCheckedChange={(checked) => {
              commitPatch(toPatch(status, { showOverlay: checked }))
            }}
          />
        </SettingsRow>

        <SettingsRow detail="Input microphone used for dictation capture." icon={<MicIcon size={16} />} title="Microphone">
          <Select
            value={deviceSelectValue}
            onValueChange={(value) => {
              if (!value) return
              commitPatch(toPatch(status, { inputDevice: value === DEFAULT_DEVICE_VALUE ? null : value }))
            }}
          >
            <SelectTrigger className="h-8 w-52 text-[12px]" data-input-device="">
              <SelectValue>{deviceSelectLabel}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={DEFAULT_DEVICE_VALUE}>System default</SelectItem>
              {inputDevices.map((device) => (
                <SelectItem key={device.id} value={device.id}>
                  {device.isDefault ? `${device.name} (Default)` : device.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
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
          icon={isListeningTest ? <SquareIcon size={16} /> : <PlayIcon size={16} />}
          title="Test dictation"
        >
          <Button
            data-test-dictation=""
            disabled={testingMic || phase === "transcribing"}
            size="sm"
            type="button"
            variant={isListeningTest ? "destructive" : "outline"}
            onClick={handleTestDictation}
          >
            {phase === "transcribing" ? (
              <>
                <LoaderIcon animate loop size={13} />
                Transcribing…
              </>
            ) : isListeningTest ? (
              <>
                <SquareIcon size={13} />
                Stop & transcribe
              </>
            ) : (
              <>
                <PlayIcon size={13} />
                Start test
              </>
            )}
          </Button>
        </SettingsRow>
      </SettingsGroup>

      {permissions.supported ? (
        <SettingsGroup data-macos-permissions="" title="macOS permissions">
          <SettingsRow
            detail="Required to capture speech from your microphone."
            icon={<MicIcon size={16} />}
            title="Microphone"
          >
            <div className="flex items-center gap-2">
              <Badge variant={permissionBadge(permissions.microphone).variant}>
                {permissionBadge(permissions.microphone).label}
              </Badge>
              <Button
                size="sm"
                type="button"
                variant="outline"
                onClick={() => {
                  openPermission("microphone")
                }}
              >
                <SettingsIcon size={13} />
                Open Settings
              </Button>
            </div>
          </SettingsRow>

          <SettingsRow
            detail="Required to auto-paste transcripts into the active application."
            icon={<CopyIcon size={16} />}
            title="Accessibility"
          >
            <div className="flex items-center gap-2">
              <Badge variant={permissionBadge(permissions.accessibility).variant}>
                {permissionBadge(permissions.accessibility).label}
              </Badge>
              <Button
                size="sm"
                type="button"
                variant="outline"
                onClick={() => {
                  openPermission("accessibility")
                }}
              >
                <SettingsIcon size={13} />
                Open Settings
              </Button>
            </div>
          </SettingsRow>

          <SettingsRow
            detail="Required to detect the global shortcut while using other apps."
            icon={<KeyIcon size={16} />}
            title="Input Monitoring"
          >
            <div className="flex items-center gap-2">
              <Badge variant={permissionBadge(permissions.inputMonitoring).variant}>
                {permissionBadge(permissions.inputMonitoring).label}
              </Badge>
              <Button
                size="sm"
                type="button"
                variant="outline"
                onClick={() => {
                  openPermission("inputMonitoring")
                }}
              >
                <SettingsIcon size={13} />
                Open Settings
              </Button>
            </div>
          </SettingsRow>

          <div className="mt-2">
            <Button size="sm" type="button" variant="ghost" onClick={reload}>
              <RefreshCwIcon size={13} />
              Refresh permissions
            </Button>
          </div>
        </SettingsGroup>
      ) : null}
    </div>
  )
}
