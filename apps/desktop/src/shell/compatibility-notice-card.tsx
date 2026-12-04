import { Button, Toast } from "rift-ds"

import {
  dismissCompatibilityNotice,
  openUpdatesSettings,
  type CompatibilityNotice,
} from "@/state/compatibility"

import "./shell.css"

export function CompatibilityNoticeCard({
  notice,
  surface = "desktop",
}: {
  notice: CompatibilityNotice
  surface?: "desktop" | "mobile"
}) {
  const marker =
    surface === "mobile" ? { "data-mobile-compatibility-notice": notice.place } : { "data-compatibility-notice": notice.place }
  return (
    <Toast
      {...marker}
      action={
        <Button
          iconLeft="cloud_download"
          label="Open Updates"
          size="compact"
          variant="secondary"
          onClick={() => {
            openUpdatesSettings()
          }}
        />
      }
      className="shell-toast"
      description={notice.description}
      dismissLabel={`Dismiss compatibility notice for ${notice.label}`}
      title={notice.title}
      variant="warning"
      onDismiss={
        notice.dismissible
          ? () => {
              dismissCompatibilityNotice(notice.key)
            }
          : undefined
      }
    />
  )
}
