import { useEffect, useState } from "react"
import { Alert, Text } from "rift-ds"

import {
  loadLocalDaemonIssue,
  onLocalDaemonIssue,
  type DaemonStartupIssue,
} from "@/lib/ipc"
import { report } from "@/lib/report"

import "./components.css"

const DEFAULT_LOG_PATH = "~/.local/state/mango/daemon.log"

export function DaemonStartupNotice({
  issue,
  onDismiss,
}: {
  issue: DaemonStartupIssue | null
  onDismiss?: () => void
}) {
  if (!issue) return null

  const logPath = issue.logPath ?? DEFAULT_LOG_PATH
  const title =
    issue.kind === "appTranslocated"
      ? "Mango.app is running from a temporary AppTranslocation folder"
      : "Local daemon failed to start"

  return (
    <div className="daemon-banner">
      <Alert
        data-daemon-startup-banner={issue.kind}
        description={
          <>
            <Text tier="paragraph-sm">
              {issue.kind === "appTranslocated" ? (
                <>
                  {"Move Mango.app to /Applications or ~/Applications and relaunch it so the local daemon can start. "}
                  <Text as="span" tier="code" tone="neutral">{`Path: ${issue.path}`}</Text>
                </>
              ) : (
                issue.message
              )}
            </Text>
            <Text className="daemon-banner-log" tier="code" tone="neutral">{`Log: ${logPath}`}</Text>
          </>
        }
        dismissLabel="Dismiss daemon startup warning"
        dismissible={onDismiss !== undefined}
        title={title}
        variant="error"
        onDismiss={onDismiss}
      />
    </div>
  )
}

export function DaemonStartupBanner() {
  const [issue, setIssue] = useState<DaemonStartupIssue | null>(null)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    let active = true
    let unlisten: (() => void) | null = null

    loadLocalDaemonIssue()
      .then((initial) => {
        if (active) setIssue(initial)
      })
      .catch(report)

    onLocalDaemonIssue((next) => {
      if (!active) return
      setIssue(next)
      if (next !== null) setDismissed(false)
    })
      .then((fn) => {
        if (active) {
          unlisten = fn
        } else {
          fn()
        }
      })
      .catch(report)

    return () => {
      active = false
      if (unlisten) unlisten()
    }
  }, [])

  return (
    <DaemonStartupNotice
      issue={dismissed ? null : issue}
      onDismiss={() => {
        setDismissed(true)
      }}
    />
  )
}