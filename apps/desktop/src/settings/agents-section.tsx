import { Switch } from "@/components/ui/switch"
import { confirmCloseStore } from "@/state/close-confirmation"

import { Panel, SectionTitle } from "./section"

export function AgentsSection() {
  const confirmClose = confirmCloseStore.use((value) => value)
  return (
    <div className="max-w-2xl">
      <SectionTitle detail="How the sidebar acts on agents." title="Agents" />
      <Panel>
        <label className="flex items-center justify-between gap-3" data-setting="confirm-close">
          <span className="flex flex-col gap-0.5">
            <span>Confirm before closing</span>
            <span className="text-muted-foreground">Ask before a session and the sessions under it close.</span>
          </span>
          <Switch
            checked={confirmClose}
            onCheckedChange={(checked) => {
              confirmCloseStore.set(checked)
            }}
          />
        </label>
      </Panel>
    </div>
  )
}
