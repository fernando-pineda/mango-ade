import { Popover as PopoverPrimitive } from "@base-ui/react/popover"

import { MENU_POPOVER_SURFACE, MENU_POPUP_MOTION } from "@/components/base/dropdown/menu-styles"
import { cx } from "@/utils/cx"

function Popover(props: PopoverPrimitive.Root.Props) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />
}

function PopoverTrigger(props: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverContent({
  className,
  side = "top",
  align = "center",
  ...props
}: Omit<PopoverPrimitive.Popup.Props, "className"> & { className?: string } & Pick<PopoverPrimitive.Positioner.Props, "side" | "align">) {
  return (
    <PopoverPrimitive.Portal data-slot="popover-portal">
      <PopoverPrimitive.Positioner align={align} side={side} sideOffset={8} className="isolate z-110">
        <PopoverPrimitive.Popup
          data-slot="popover-content"
          className={cx(MENU_POPOVER_SURFACE, MENU_POPUP_MOTION, "w-72 p-1.5 text-text-primary outline-none", className)}
          {...props}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  )
}

export { Popover, PopoverContent, PopoverTrigger }
