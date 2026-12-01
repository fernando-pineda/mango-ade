import { AnimatePresence, motion } from "motion/react"
import { useId } from "react"

import { SmartphoneIcon } from "@/components/animate-ui/icons/smartphone"
import { Button } from "@/components/ui/button"

export function MobileHandoffOverlay({
  open,
  sessionName,
  takingOver,
  onTakeover,
}: {
  open: boolean
  sessionName: string | undefined
  takingOver: boolean
  onTakeover: () => void
}) {
  const titleId = useId()
  const descriptionId = useId()

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="mobile-handoff"
          animate={{ opacity: 1 }}
          aria-describedby={descriptionId}
          aria-labelledby={titleId}
          className="absolute inset-0 z-20 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm"
          data-mobile-handoff="true"
          exit={{ opacity: 0 }}
          initial={{ opacity: 0 }}
          role="dialog"
          transition={{ duration: 0.16, ease: "easeOut" }}
        >
          <motion.div
            animate={{ opacity: 1, scale: 1, y: 0 }}
            className="flex w-full max-w-sm flex-col items-center gap-4 rounded-xl border border-border/80 bg-popover/95 p-6 text-center shadow-2xl"
            exit={{ opacity: 0, scale: 0.96, y: 6 }}
            initial={{ opacity: 0, scale: 0.96, y: 6 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
          >
            <div className="flex size-11 items-center justify-center rounded-xl bg-primary/12 text-primary ring-1 ring-primary/25">
              <SmartphoneIcon animate="default" size={20} />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-[15px] font-medium text-foreground" id={titleId}>
                Viewing on mobile
              </h2>
              <p className="text-[13px] leading-relaxed text-muted-foreground" id={descriptionId}>
                {sessionName ? (
                  <>
                    <span className="font-medium text-foreground">{sessionName}</span> is currently open on mobile. View
                    on desktop again to take over and resize the terminal.
                  </>
                ) : (
                  "This session is currently open on mobile. View on desktop again to take over and resize the terminal."
                )}
              </p>
            </div>
            <Button className="w-full" disabled={takingOver} onClick={onTakeover}>
              {takingOver ? "Switching to desktop…" : "View on desktop"}
            </Button>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
