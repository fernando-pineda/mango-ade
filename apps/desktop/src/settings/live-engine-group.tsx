import { RiHardDrive2Line } from "@remixicon/react"
import { useEffect, useState } from "react"

import { Chip } from "@/components/base/badges/chip"
import { localModel, type LiveSettings, type LocalModel } from "@/live-control/ipc"

import { SettingsGroup, SettingsRow } from "./settings-row"

export function localModelSummary(model: LocalModel | null): { label: string; detail: string; ready: boolean } {
  if (model === null) return { label: "Checking", detail: "Looking for the local model on this Mac.", ready: false }
  if (!model.found) return { label: "Not found", detail: model.reason ?? "The local model is not on this Mac.", ready: false }
  return { label: model.running ? "Running" : "Ready", detail: model.model ?? "", ready: true }
}

export function LiveEngineGroup({ settings }: { settings: LiveSettings }) {
  const [model, setModel] = useState<LocalModel | null>(null)
  useEffect(() => {
    let current = true
    localModel()
      .then((found) => {
        if (current) setModel(found)
      })
      .catch((failure: unknown) => {
        if (current) setModel({ found: false, running: false, server: null, model: null, reason: String(failure) })
      })
    return () => {
      current = false
    }
  }, [settings.local_server, settings.local_models])
  const summary = localModelSummary(model)
  return (
    <SettingsGroup data-live-engine="" title="Engine">
      <SettingsRow data-live-local-model={summary.ready ? "ready" : "missing"} detail={<span className="break-all">{summary.detail}</span>} icon={<RiHardDrive2Line size={16} />} title="Local model">
        <Chip color={summary.ready ? "lime" : "neutral"} variant="caption">
          {summary.label}
        </Chip>
      </SettingsRow>
    </SettingsGroup>
  )
}