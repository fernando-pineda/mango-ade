import { XIcon } from "@/components/animate-ui/icons/x"
import { Switch } from "@/components/ui/switch"
import { confirmCloseStore } from "@/state/close-confirmation"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

export function AgentsSection() {
  const confirmClose = confirmCloseStore.use((value) => value)
  return (
    <div className="max-w-2xl">
      <SectionTitle detail="How the sidebar acts on agents." title="Agents" />
      <SettingsGroup title="Sidebar">
        <SettingsRow
          data-setting="confirm-close"
          detail="Ask before a session and the sessions under it close."
          icon={<XIcon size={16} />}
          render={<label />}
          title="Confirm before closing"
        >
          <Switch
            checked={confirmClose}
            onCheckedChange={(checked) => {
              confirmCloseStore.set(checked)
            }}
          />
        </SettingsRow>
      </SettingsGroup>
    </div>
  )
}
