import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useEffect } from "react"

import { CloudDownloadIcon } from "@/components/animate-ui/icons/cloud-download"
import { XIcon } from "@/components/animate-ui/icons/x"
import { Button } from "@/components/ui/button"
import { Item, ItemActions, ItemContent, ItemDescription, ItemFooter, ItemTitle } from "@/components/ui/item"
import { openUrl } from "@/lib/ipc"
import { report } from "@/lib/report"
import { availableUpdateTag, dismissUpdate, releaseUrl, startUpdateChecks, updatesStore } from "@/state/updates"
import { settingsSectionStore, viewStore } from "@/state/view"

export function UpdateToast() {
  const state = updatesStore.use((current) => current)
  const reduceMotion = useReducedMotion() ?? false

  useEffect(() => startUpdateChecks(), [])

  const tag = availableUpdateTag(state)
  const appVersion = state.appVersion
  const versionLabel = appVersion ? (appVersion.startsWith("v") ? appVersion : `v${appVersion}`) : null

  return (
    <AnimatePresence initial={false}>
      {tag && versionLabel ? (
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
              <ItemDescription className="line-clamp-none leading-relaxed">
                {`You are running ${versionLabel}.`}
              </ItemDescription>
            </ItemContent>
            <ItemActions className="-mt-1 -mr-1 shrink-0">
              <Button
                aria-label="Dismiss update notification"
                className="rounded-full text-muted-foreground hover:text-foreground"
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
                size="xs"
                type="button"
                onClick={() => {
                  openUrl(releaseUrl(tag)).catch(report)
                }}
              >
                <CloudDownloadIcon aria-hidden data-icon="inline-start" size={12} />
                View release
              </Button>
              <Button
                size="xs"
                type="button"
                variant="outline"
                onClick={() => {
                  settingsSectionStore.set("updates")
                  viewStore.set("settings")
                }}
              >
                Updates
              </Button>
            </ItemFooter>
          </Item>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}