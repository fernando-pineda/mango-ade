import { ToggleSwitch } from "rift-ds"

import { confirmCloseStore } from "@/state/close-confirmation"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"
import "./settings.css"

export function AgentsSection() {
  const confirmClose = confirmCloseStore.use((value) => value)
  return (
    <div className="settings-section">
      <SectionTitle detail="How the sidebar acts on agents." title="Agents" />
      <SettingsGroup title="Sidebar">
        <SettingsRow
          data-setting="confirm-close"
          detail="Ask before a session and the sessions under it close."
          icon="close"
          render={<label />}
          title="Confirm before closing"
        >
          <ToggleSwitch
            aria-label="Confirm before closing"
            checked={confirmClose}
            showLabel={false}
            onCheckedChange={(checked) => {
              confirmCloseStore.set(checked)
            }}
          />
        </SettingsRow>
      </SettingsGroup>
    </div>
  )
}
