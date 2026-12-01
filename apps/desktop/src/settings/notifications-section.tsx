import { useState } from "react"

import { BellIcon } from "@/components/animate-ui/icons/bell"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { TriangleAlertIcon } from "@/components/animate-ui/icons/triangle-alert"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { IS_MAC, IS_MOBILE } from "@/lib/platform"
import { report } from "@/lib/report"
import {
  notificationPermissionStore,
  notificationsEnabledStore,
  type NotificationPermissionStatus,
} from "@/notifications/notification-setting"
import { refreshNotificationPermission, requestNotificationPermission } from "@/notifications/notifications"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

function permissionRowCopy(permission: NotificationPermissionStatus, mobile: boolean, mac: boolean) {
  if (permission === "denied") {
    return {
      title: "Notifications are blocked",
      detail: mobile
        ? "Enable notifications for Mango in iOS Settings > Notifications > Mango."
        : mac
          ? "Enable notifications for Mango in System Settings > Notifications > Mango."
          : "Allow notifications for Mango in system settings.",
      action: "Check again",
      loadingText: "Checking…",
      icon: <TriangleAlertIcon className="text-amber-400" size={16} />,
    }
  }
  if (permission === "default") {
    return {
      title: "Permission needed",
      detail: "Allow notifications so Mango can alert you when an agent waits or finishes.",
      action: "Allow",
      loadingText: "Requesting…",
      icon: <BellIcon size={16} />,
    }
  }
  return null
}

export function NotificationsSection() {
  const enabled = notificationsEnabledStore.use((value) => value)
  const permission = notificationPermissionStore.use((value) => value)
  const [requesting, setRequesting] = useState(false)
  const notice = enabled ? permissionRowCopy(permission, IS_MOBILE, IS_MAC) : null

  const syncPermission = (mode: "request" | "refresh") => {
    setRequesting(true)
    const run = mode === "refresh" && IS_MAC && !IS_MOBILE ? refreshNotificationPermission : requestNotificationPermission
    run()
      .catch(report)
      .finally(() => {
        setRequesting(false)
      })
  }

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
              if (checked && permission !== "granted") syncPermission(permission === "denied" ? "refresh" : "request")
            }}
          />
        </SettingsRow>
        {notice === null ? null : (
          <SettingsRow
            data-notification-permission={permission}
            detail={notice.detail}
            icon={notice.icon}
            title={notice.title}
          >
            <Button
              aria-busy={requesting || undefined}
              disabled={requesting}
              size="sm"
              type="button"
              onClick={() => {
                syncPermission(permission === "denied" ? "refresh" : "request")
              }}
            >
              {requesting ? <LoaderIcon animate loop size={13} /> : null}
              {requesting ? notice.loadingText : notice.action}
            </Button>
          </SettingsRow>
        )}
      </SettingsGroup>
    </div>
  )
}
