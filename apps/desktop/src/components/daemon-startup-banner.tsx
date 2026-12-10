import { RiAlertLine } from "@remixicon/react"
import { useEffect, useState } from "react"

import { NoticeCard } from "@/components/notice-card"
import {
  loadLocalDaemonIssue,
  onLocalDaemonIssue,
  type DaemonStartupIssue,
} from "@/lib/ipc"
import { report } from "@/lib/report"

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
    <div className="px-3 pt-3">
      <NoticeCard
        data-daemon-startup-banner={issue.kind}
        description={
          <>
            {issue.kind === "appTranslocated" ? (
              <>
                {"Move Mango.app to /Applications or ~/Applications and relaunch it so the local daemon can start. "}
                <span className="font-mono text-body-2-regular text-text-secondary">{`Path: ${issue.path}`}</span>
              </>
            ) : (
              issue.message
            )}
            <span className="mt-1 block font-mono text-body-2-regular break-all text-text-tertiary">{`Log: ${logPath}`}</span>
          </>
        }
        dismissLabel="Dismiss daemon startup warning"
        icon={RiAlertLine}
        role="alert"
        title={title}
        tone="error"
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