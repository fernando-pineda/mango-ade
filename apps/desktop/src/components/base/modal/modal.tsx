import { createContext, useContext, useState, type ReactNode } from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"

import { CloseButton } from "@/components/base/buttons/close-button"
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade"
import { cx } from "@/utils/cx"

import { createBackdropPress } from "./backdrop-press"

export type ModalSize = "sm" | "md" | "lg" | "xl"

const styles = {
  backdrop: "fixed inset-0 z-100 bg-black/70 transition-opacity duration-300 ease-out data-[ending-style]:opacity-0 data-[starting-style]:opacity-0",
  viewport: "fixed inset-x-0 top-0 z-100 flex h-dvh items-center justify-center p-4 sm:p-6",
  popup: [
    "relative flex max-h-full w-full flex-col outline-none",
    "transform-gpu transition-[opacity,scale,filter] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]",
    "data-[ending-style]:opacity-0 data-[starting-style]:opacity-0",
    "motion-safe:data-[ending-style]:scale-[0.85] motion-safe:data-[ending-style]:blur-[4px]",
    "motion-safe:data-[starting-style]:scale-[0.85] motion-safe:data-[starting-style]:blur-[4px]",
    "flex min-h-0 flex-col gap-2 overflow-clip py-4",
    "rounded-3xl border border-separator-border bg-background-full text-text-primary shadow-xs",
  ].join(" "),
  size: {
    sm: "max-w-[400px]",
    md: "max-w-[480px]",
    lg: "max-w-[640px]",
    xl: "max-w-[800px]",
  },
}

const CloseContext = createContext<() => void>(() => {})

export function useModalClose() {
  return useContext(CloseContext)
}

export interface ModalProps {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  size?: ModalSize
  align?: "center" | "top"
  isDismissable?: boolean
  isKeyboardDismissDisabled?: boolean
  role?: "dialog" | "alertdialog"
  "aria-label"?: string
  className?: string
  children: ReactNode
}

export function Modal({
  isOpen,
  onOpenChange,
  size = "md",
  align = "center",
  isDismissable = true,
  isKeyboardDismissDisabled = false,
  role,
  "aria-label": ariaLabel,
  className,
  children,
}: ModalProps) {
  const [backdropPress] = useState(createBackdropPress)
  return (
    <DialogPrimitive.Root
      disablePointerDismissal={!isDismissable}
      open={isOpen}
      onOpenChange={(open, details) => {
        if (!open && ((isKeyboardDismissDisabled && details.reason === "escape-key") || !backdropPress.allows(details.reason, details.event))) {
          details.cancel()
          return
        }
        onOpenChange(open)
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className={styles.backdrop} data-slot="modal-backdrop" onPointerDownCapture={backdropPress.start} />
        <DialogPrimitive.Viewport
          className={cx(styles.viewport, align === "top" && "items-start pt-[12vh] sm:pt-[12vh]")}
          data-slot="modal-viewport"
          onPointerDownCapture={backdropPress.start}
        >
          <DialogPrimitive.Popup
            className={cx(styles.popup, styles.size[size], className)}
            data-slot="modal"
            {...(role ? { role } : {})}
            {...(ariaLabel ? { "aria-label": ariaLabel } : {})}
          >
            <CloseContext.Provider
              value={() => {
                onOpenChange(false)
              }}
            >
              {children}
            </CloseContext.Provider>
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

export interface ModalHeaderProps {
  title: ReactNode
  description?: ReactNode
  showCloseButton?: boolean
  closeLabel?: string
  className?: string
  children?: ReactNode
}

export function ModalHeader({ title, description, showCloseButton = true, closeLabel = "Close", className, children }: ModalHeaderProps) {
  const close = useModalClose()
  return (
    <div className={cx("flex shrink-0 items-start gap-3 px-4", className)}>
      <div className="flex min-w-0 flex-1 flex-col">
        <DialogPrimitive.Title className="py-1 text-body-medium break-words text-text-primary">{title}</DialogPrimitive.Title>
        {description != null && description !== false ? (
          <DialogPrimitive.Description className="text-body-regular break-words text-text-secondary">{description}</DialogPrimitive.Description>
        ) : null}
        {children}
      </div>
      {showCloseButton ? <CloseButton aria-label={closeLabel} className="mt-0.5 -me-1 shrink-0" size="sm" onClick={close} /> : null}
    </div>
  )
}

export function ModalTitle({ className, children }: { className?: string; children: ReactNode }) {
  return <DialogPrimitive.Title className={className}>{children}</DialogPrimitive.Title>
}

export function ModalBody({ className, children }: { className?: string; children: ReactNode }) {
  const fade = useScrollFade()
  return (
    <div className="group/body relative flex min-h-0 flex-1 flex-col last:-mb-4">
      <div
        className={cx("min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-1 text-body-regular text-text-secondary group-last/body:pb-4", className)}
        onScroll={fade.onScroll}
      >
        {children}
      </div>
      <ScrollFade progress={fade.progress} surfaceClassName="from-background-full" />
    </div>
  )
}

export function ModalFooter({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("mt-2 flex shrink-0 flex-col-reverse gap-2 px-4 sm:flex-row sm:items-center sm:justify-end", className)}>{children}</div>
}
