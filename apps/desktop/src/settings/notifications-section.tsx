import { RiAlertLine, RiNotification3Line } from "@remixicon/react"
import { useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { PendingGlyph } from "@/components/pending-glyph"
import { Switch } from "@/components/base/switch/switch"
import { IS_ANDROID, IS_MAC, IS_MOBILE } from "@/lib/platform"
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
        ? IS_ANDROID
          ? "Enable notifications for Mango in Android Settings > Apps > Mango > Notifications."
          : "Enable notifications for Mango in iOS Settings > Notifications > Mango."
        : mac
          ? "Enable notifications for Mango in System Settings > Notifications > Mango."
          : "Allow notifications for Mango in system settings.",
      action: "Check again",
      loadingText: "Checking…",
      icon: <RiAlertLine className="text-status-yellow-text" size={16} />,
    }
  }
  if (permission === "default") {
    return {
      title: "Permission needed",
      detail: "Allow notifications so Mango can alert you when an agent waits or finishes.",
      action: "Allow",
      loadingText: "Requesting…",
      icon: <RiNotification3Line size={16} />,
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

  const toggle = (checked: boolean) => {
    notificationsEnabledStore.set(checked)
    if (checked && permission !== "granted") syncPermission(permission === "denied" ? "refresh" : "request")
  }

  return (
    <div className="max-w-2xl">
      <SectionTitle detail="A system notification when an agent you are not looking at waits for you or finishes." title="Notifications" />
      <SettingsGroup title="System notifications">
        <SettingsRow
          className="cursor-pointer"
          detail="On by default, kept in this app."
          icon={<RiNotification3Line size={16} />}
          title="Notify when an agent waits or finishes"
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest("[data-setting]")) return
            toggle(!enabled)
          }}
        >
          <Switch data-setting="notifications" isSelected={enabled} onChange={toggle} />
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
              size="small"
              leadingIcon={requesting ? PendingGlyph : undefined}
              onClick={() => {
                syncPermission(permission === "denied" ? "refresh" : "request")
              }}
            >
              {requesting ? notice.loadingText : notice.action}
            </Button>
          </SettingsRow>
        )}
      </SettingsGroup>
    </div>
  )
}
