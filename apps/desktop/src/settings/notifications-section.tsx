import { BellIcon } from "@/components/animate-ui/icons/bell"
import { Switch } from "@/components/ui/switch"
import { notificationsEnabledStore } from "@/notifications/notification-setting"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

export function NotificationsSection() {
  const enabled = notificationsEnabledStore.use((value) => value)
  return (
    <div className="max-w-2xl">
      <SectionTitle detail="A system notification when an agent you are not looking at waits for you or finishes." title="Notifications" />
      <SettingsGroup title="System notifications">
        <SettingsRow
          detail="On by default, kept in this app."
          icon={<BellIcon size={16} />}
          render={<label />}
          title="Notify when an agent waits or finishes"
        >
          <Switch
            checked={enabled}
            data-setting="notifications"
            onCheckedChange={(checked) => {
              notificationsEnabledStore.set(checked)
            }}
          />
        </SettingsRow>
      </SettingsGroup>
    </div>
  )
}
