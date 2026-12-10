import { RiDownloadCloud2Line } from "@remixicon/react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useEffect } from "react"

import { Button } from "@/components/base/buttons/button"
import { PendingGlyph } from "@/components/pending-glyph"
import { NoticeCard } from "@/components/notice-card"
import { IS_MOBILE } from "@/lib/platform"
import {
  availableUpdateTag,
  dismissUpdate,
  startAppUpdate,
  startUpdateChecks,
  updatesStore,
  type AppInstallState,
} from "@/state/updates"

const PHASE_LABEL = {
  downloading: "Downloading…",
  verifying: "Verifying…",
  installing: "Installing…",
  relaunching: "Relaunching…",
} as const

function installDescription(appInstall: AppInstallState, versionLabel: string | null): string {
  if (appInstall.kind === "error") return appInstall.message
  if (appInstall.kind === "busy") {
    switch (appInstall.phase) {
      case "downloading":
        return appInstall.progressPercent !== null
          ? `Downloading update… ${String(Math.round(appInstall.progressPercent))}%`
          : "Downloading update…"
      case "verifying":
        return "Verifying update…"
      case "installing":
        return "Installing update…"
      case "relaunching":
        return "Relaunching Mango…"
    }
  }
  return versionLabel ? `You are running ${versionLabel}.` : ""
}

export function UpdateToast() {
  const state = updatesStore.use((current) => current)
  const reduceMotion = useReducedMotion() ?? false

  useEffect(() => startUpdateChecks(), [])

  if (IS_MOBILE) return null

  const tag = availableUpdateTag(state)
  const appVersion = state.appVersion
  const versionLabel = appVersion ? (appVersion.startsWith("v") ? appVersion : `v${appVersion}`) : null
  const appInstall = state.appInstall
  const busy = appInstall.kind === "busy"
  const visible = tag !== null && (versionLabel !== null || appInstall.kind !== "idle")

  return (
    <AnimatePresence initial={false}>
      {visible && tag ? (
        <motion.div
          key={tag}
          animate={{ opacity: 1, y: 0 }}
          aria-live="polite"
          className="pointer-events-auto"
          data-update-popup={tag}
          exit={{ opacity: 0, y: 12 }}
          initial={{ opacity: 0, y: 12 }}
          role="status"
          transition={{ duration: reduceMotion ? 0.12 : 0.2, ease: "easeOut" }}
        >
          <NoticeCard
            description={
              <span className={appInstall.kind === "error" ? "text-text-destructive" : undefined}>
                {installDescription(appInstall, versionLabel)}
              </span>
            }
            dismissDisabled={busy}
            dismissLabel="Dismiss update notification"
            icon={RiDownloadCloud2Line}
            title={`Mango ${tag} is available`}
            tone="information"
            onDismiss={() => {
              dismissUpdate(tag)
            }}
          >
            <Button
              disabled={busy}
              leadingIcon={busy ? PendingGlyph : RiDownloadCloud2Line}
              size="small"
              onClick={() => {
                void startAppUpdate(tag)
              }}
            >
              {appInstall.kind === "busy" ? PHASE_LABEL[appInstall.phase] : "Install and relaunch"}
            </Button>
          </NoticeCard>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
