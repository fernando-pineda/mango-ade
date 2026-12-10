import type { ReactNode } from "react"
import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox"

import { MENU_ITEM, MENU_POPOVER_SURFACE, MENU_POPUP_MOTION } from "@/components/base/dropdown/menu-styles"
import { inputElementClassName } from "@/components/base/input/input"
import { cx } from "@/utils/cx"

const FIELD =
  "flex w-full items-center gap-2 rounded-2lg bg-background-tertiary-default p-2 text-foreground-icon-tertiary ring-2 ring-transparent ring-inset transition-shadow hover:ring-border-button-hover focus-within:ring-border-button-active"

const Combobox = ComboboxPrimitive.Root

function ComboboxInput({ leadingSlot, className, ...props }: Omit<ComboboxPrimitive.Input.Props, "className"> & { className?: string; leadingSlot?: ReactNode }) {
  return (
    <div className={FIELD} data-slot="combobox-field">
      {leadingSlot}
      <ComboboxPrimitive.Input data-slot="combobox-input" className={cx(inputElementClassName, "px-1", className)} {...props} />
    </div>
  )
}

function ComboboxTrigger({ className, ...props }: Omit<ComboboxPrimitive.Trigger.Props, "className"> & { className?: string }) {
  return (
    <ComboboxPrimitive.Trigger
      data-slot="combobox-trigger"
      className={cx(
        "flex h-9 w-full cursor-pointer items-center gap-2 rounded-2lg border border-border-button-default bg-background-primary-default px-2.5 text-start text-body-regular text-text-primary shadow-xs outline-none transition-colors hover:border-border-button-hover hover:bg-background-primary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring data-popup-open:border-border-button-active",
        className,
      )}
      {...props}
    />
  )
}

function ComboboxSearch({ className, ...props }: Omit<ComboboxPrimitive.Input.Props, "className"> & { className?: string }) {
  return <ComboboxPrimitive.Input data-slot="combobox-search" className={cx(inputElementClassName, "h-9", className)} {...props} />
}

function ComboboxContent({
  className,
  anchor,
  ...props
}: Omit<ComboboxPrimitive.Popup.Props, "className"> & { className?: string } & Pick<ComboboxPrimitive.Positioner.Props, "anchor">) {
  return (
    <ComboboxPrimitive.Portal>
      <ComboboxPrimitive.Positioner side="bottom" sideOffset={6} align="start" anchor={anchor} className="isolate z-110">
        <ComboboxPrimitive.Popup
          data-slot="combobox-content"
          className={cx(
            MENU_POPOVER_SURFACE,
            MENU_POPUP_MOTION,
            "max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) overflow-hidden p-0",
            className,
          )}
          {...props}
        />
      </ComboboxPrimitive.Positioner>
    </ComboboxPrimitive.Portal>
  )
}

function ComboboxList({ className, ...props }: Omit<ComboboxPrimitive.List.Props, "className"> & { className?: string }) {
  return (
    <ComboboxPrimitive.List
      data-slot="combobox-list"
      className={cx("flex scroll-py-1 flex-col gap-0.5 overflow-y-auto overscroll-contain p-1.5 data-empty:p-0", className)}
      {...props}
    />
  )
}

function ComboboxItem({ className, ...props }: Omit<ComboboxPrimitive.Item.Props, "className"> & { className?: string }) {
  return (
    <ComboboxPrimitive.Item
      data-slot="combobox-item"
      className={cx(
        MENU_ITEM,
        "cursor-default px-2 py-0 data-highlighted:bg-dropdown-item-hover-background data-disabled:pointer-events-none data-disabled:opacity-50",
        className,
      )}
      {...props}
    />
  )
}

function ComboboxEmpty({ className, ...props }: Omit<ComboboxPrimitive.Empty.Props, "className"> & { className?: string }) {
  return <ComboboxPrimitive.Empty data-slot="combobox-empty" className={cx("px-3 py-3 text-text-secondary empty:hidden", className)} {...props} />
}

export { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxSearch, ComboboxTrigger }
