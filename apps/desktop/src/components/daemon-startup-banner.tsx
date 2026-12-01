import { useEffect, useState } from "react"

import { TriangleAlertIcon } from "@/components/animate-ui/icons/triangle-alert"
import { XIcon } from "@/components/animate-ui/icons/x"
import { Button } from "@/components/ui/button"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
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
    <div className="px-4 pt-3">
      <Item
        className="items-start border-destructive/40 bg-destructive/10 text-foreground"
        data-daemon-startup-banner={issue.kind}
        role="alert"
        variant="outline"
      >
        <ItemMedia className="text-destructive" variant="icon">
          <TriangleAlertIcon aria-hidden size={16} />
        </ItemMedia>
        <ItemContent className="min-w-0 gap-1">
          <ItemTitle className="w-full line-clamp-none font-semibold text-foreground">
            {title}
          </ItemTitle>
          <ItemDescription className="line-clamp-none text-foreground/85">
            {issue.kind === "appTranslocated" ? (
              <>
                {"Move Mango.app to /Applications or ~/Applications and relaunch it so the local daemon can start. "}
                <span className="font-mono text-xs text-muted-foreground">{`Path: ${issue.path}`}</span>
              </>
            ) : (
              issue.message
            )}
          </ItemDescription>
          <p className="font-mono text-xs text-muted-foreground break-all">{`Log: ${logPath}`}</p>
        </ItemContent>
        {onDismiss ? (
          <ItemActions className="-mt-1 -mr-1 shrink-0">
            <Button
              aria-label="Dismiss daemon startup warning"
              className="rounded-full text-muted-foreground hover:text-foreground"
              size="icon-xs"
              type="button"
              variant="ghost"
              onClick={onDismiss}
            >
              <XIcon aria-hidden size={14} />
            </Button>
          </ItemActions>
        ) : null}
      </Item>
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