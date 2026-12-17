import { RiComputerLine, RiHardDrive2Line } from "@remixicon/react"
import { useEffect, useState } from "react"

import { Chip } from "@/components/base/badges/chip"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { localModel, type LiveSettings, type LocalModel, type PlannerKind } from "@/live-control/ipc"

import { SettingsGroup, SettingsRow } from "./settings-row"

const ENGINES: readonly PlannerKind[] = ["swooplet", "cerebras"]

export function localModelSummary(model: LocalModel | null): { label: string; detail: string; ready: boolean } {
  if (model === null) return { label: "Checking", detail: "Looking for the Swooplet model on this Mac.", ready: false }
  if (!model.found) return { label: "Not found", detail: model.reason ?? "The Swooplet model is not on this Mac.", ready: false }
  return { label: model.running ? "Running" : "Ready", detail: model.model ?? "", ready: true }
}

export function LiveEngineGroup({ settings, save }: { settings: LiveSettings; save: (change: Partial<LiveSettings>) => void }) {
  const [model, setModel] = useState<LocalModel | null>(null)
  const local = settings.engine === "swooplet"
  useEffect(() => {
    if (!local) return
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
  }, [local, settings.local_server, settings.local_models])
  const summary = localModelSummary(model)
  return (
    <SettingsGroup data-live-engine="" title="Engine">
      <SettingsRow
        detail="Swooplet is a small model that runs on this Mac: it reads the screen and acts without sending it anywhere. Cerebras plans in the cloud."
        icon={<RiComputerLine size={16} />}
        title="Model that sees and controls this Mac"
      >
        <SegmentedControl
          aria-label="Engine"
          selectedKeys={[settings.engine]}
          onSelectionChange={(keys) => {
            const next = ENGINES.find((engine) => keys.has(engine))
            if (next) save({ engine: next })
          }}
        >
          <SegmentedControlItem id="swooplet">On this Mac</SegmentedControlItem>
          <SegmentedControlItem id="cerebras">Cerebras</SegmentedControlItem>
        </SegmentedControl>
      </SettingsRow>
      {local ? (
        <SettingsRow data-live-local-model={summary.ready ? "ready" : "missing"} detail={<span className="break-all">{summary.detail}</span>} icon={<RiHardDrive2Line size={16} />} title="Swooplet model">
            <Chip color={summary.ready ? "lime" : "neutral"} variant="caption">
              {summary.label}
            </Chip>
          </SettingsRow>
      ) : null}
    </SettingsGroup>
  )
}