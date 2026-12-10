import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu"

import { MENU_ITEM, MENU_POPOVER_SURFACE, MENU_POPUP_MOTION } from "@/components/base/dropdown/menu-styles"
import { cx } from "@/utils/cx"

function ContextMenu(props: ContextMenuPrimitive.Root.Props) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />
}

function ContextMenuTrigger({ className, ...props }: Omit<ContextMenuPrimitive.Trigger.Props, "className"> & { className?: string }) {
  return <ContextMenuPrimitive.Trigger data-slot="context-menu-trigger" className={cx("select-none", className)} {...props} />
}

function ContextMenuContent({ className, ...props }: Omit<ContextMenuPrimitive.Popup.Props, "className"> & { className?: string }) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Positioner className="isolate z-110 outline-none" align="start" alignOffset={4} side="right">
        <ContextMenuPrimitive.Popup
          data-slot="context-menu-content"
          className={cx(MENU_POPOVER_SURFACE, MENU_POPUP_MOTION, "flex max-h-(--available-height) min-w-44 flex-col gap-0.5 rounded-[14px] p-1 outline-none", className)}
          {...props}
        />
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  )
}

function ContextMenuItem({
  className,
  variant = "default",
  ...props
}: Omit<ContextMenuPrimitive.Item.Props, "className"> & { className?: string; variant?: "default" | "destructive" }) {
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      data-variant={variant}
      className={cx(
        MENU_ITEM,
        "cursor-default px-2 py-1.5 text-body-medium data-highlighted:bg-dropdown-item-hover-background data-disabled:pointer-events-none data-disabled:opacity-50 data-[variant=destructive]:text-text-destructive",
        className,
      )}
      {...props}
    />
  )
}

export { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger }
