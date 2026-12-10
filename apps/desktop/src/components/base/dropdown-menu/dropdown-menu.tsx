import { Menu as MenuPrimitive } from "@base-ui/react/menu"

import { MENU_ITEM, MENU_POPOVER_SURFACE, MENU_POPUP_MOTION } from "@/components/base/dropdown/menu-styles"
import { cx } from "@/utils/cx"

function DropdownMenu(props: MenuPrimitive.Root.Props) {
  return <MenuPrimitive.Root data-slot="dropdown-menu" {...props} />
}

function DropdownMenuTrigger(props: MenuPrimitive.Trigger.Props) {
  return <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />
}

function DropdownMenuContent({
  align = "start",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 6,
  className,
  ...props
}: Omit<MenuPrimitive.Popup.Props, "className"> & { className?: string } & Pick<MenuPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset">) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner className="isolate z-110 outline-none" align={align} alignOffset={alignOffset} side={side} sideOffset={sideOffset}>
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-content"
          className={cx(
            MENU_POPOVER_SURFACE,
            MENU_POPUP_MOTION,
            "flex max-h-(--available-height) min-w-48 origin-(--transform-origin) flex-col gap-0.5 overflow-x-hidden rounded-[14px] p-1 outline-none",
            className,
          )}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  )
}

function DropdownMenuGroup(props: MenuPrimitive.Group.Props) {
  return <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />
}

function DropdownMenuLabel({ className, ...props }: Omit<MenuPrimitive.GroupLabel.Props, "className"> & { className?: string }) {
  return (
    <MenuPrimitive.GroupLabel
      data-slot="dropdown-menu-label"
      className={cx("px-2 pt-1.5 pb-1 text-body-2-medium text-text-secondary", className)}
      {...props}
    />
  )
}

function DropdownMenuItem({
  className,
  variant = "default",
  ...props
}: Omit<MenuPrimitive.Item.Props, "className"> & { className?: string; variant?: "default" | "destructive" }) {
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-variant={variant}
      className={cx(
        MENU_ITEM,
        "cursor-default px-2 py-1.5 text-body-medium select-none data-highlighted:bg-dropdown-item-hover-background data-disabled:pointer-events-none data-disabled:opacity-50 data-[variant=destructive]:text-text-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:text-foreground-icon-secondary data-[variant=destructive]:[&_svg]:text-text-destructive",
        className,
      )}
      {...props}
    />
  )
}

function DropdownMenuSeparator({ className, ...props }: Omit<MenuPrimitive.Separator.Props, "className"> & { className?: string }) {
  return <MenuPrimitive.Separator data-slot="dropdown-menu-separator" className={cx("-mx-1 my-1 h-px shrink-0 bg-border-button-default", className)} {...props} />
}

export { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger }
