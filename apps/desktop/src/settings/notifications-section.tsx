import { Switch } from "@/components/ui/switch"
import { notificationsEnabledStore } from "@/notifications/notification-setting"

import { Panel, SectionTitle } from "./section"

export function NotificationsSection() {
  const enabled = notificationsEnabledStore.use((value) => value)
  return (
    <div className="max-w-2xl">
      <SectionTitle detail="A system notification when an agent you are not looking at waits for you or finishes." title="Notifications" />
      <Panel>
        <label className="flex items-center justify-between gap-3">
          <span>Notify when an agent waits or finishes</span>
          <Switch
            checked={enabled}
            data-setting="notifications"
            onCheckedChange={(checked) => {
              notificationsEnabledStore.set(checked)
            }}
          />
        </label>
      </Panel>
    </div>
  )
}
