import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useEffect } from "react"

import { CloudDownloadIcon } from "@/components/animate-ui/icons/cloud-download"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { XIcon } from "@/components/animate-ui/icons/x"
import { Button } from "@/components/ui/button"
import { Item, ItemActions, ItemContent, ItemDescription, ItemFooter, ItemTitle } from "@/components/ui/item"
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
          <Item
            className="items-start gap-3 rounded-2xl border-border/90 bg-card/90 p-4 shadow-[0_1px_0_rgba(255,255,255,0.1)_inset,0_1px_2px_rgba(0,0,0,0.04),0_4px_14px_rgba(0,0,0,0.05)] backdrop-blur-xl backdrop-saturate-150 dark:border-border dark:shadow-[0_1px_0_rgba(255,255,255,0.06)_inset,0_1px_2px_rgba(0,0,0,0.35),0_4px_20px_rgba(0,0,0,0.35)]"
            variant="outline"
          >
            <ItemContent className="min-w-0 gap-1">
              <ItemTitle className="w-full font-semibold text-foreground leading-snug">
                {`Mango ${tag} is available`}
              </ItemTitle>
              <ItemDescription
                className={
                  appInstall.kind === "error"
                    ? "line-clamp-none leading-relaxed text-destructive"
                    : "line-clamp-none leading-relaxed"
                }
              >
                {installDescription(appInstall, versionLabel)}
              </ItemDescription>
            </ItemContent>
            <ItemActions className="-mt-1 -mr-1 shrink-0">
              <Button
                aria-label="Dismiss update notification"
                className="rounded-full text-muted-foreground hover:text-foreground"
                disabled={busy}
                size="icon-xs"
                type="button"
                variant="ghost"
                onClick={() => {
                  dismissUpdate(tag)
                }}
              >
                <XIcon aria-hidden size={14} />
              </Button>
            </ItemActions>
            <ItemFooter className="justify-start gap-2 pt-1">
              <Button
                disabled={busy}
                size="xs"
                type="button"
                onClick={() => {
                  void startAppUpdate(tag)
                }}
              >
                {busy ? (
                  <LoaderIcon animate loop size={12} />
                ) : (
                  <CloudDownloadIcon aria-hidden data-icon="inline-start" size={12} />
                )}
                {appInstall.kind === "busy" ? PHASE_LABEL[appInstall.phase] : "Install and relaunch"}
              </Button>
            </ItemFooter>
          </Item>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
