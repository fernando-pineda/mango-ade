import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card"

import { MENU_POPOVER_SURFACE, MENU_POPUP_MOTION } from "@/components/base/dropdown/menu-styles"
import { cx } from "@/utils/cx"

function HoverCard(props: PreviewCardPrimitive.Root.Props) {
  return <PreviewCardPrimitive.Root data-slot="hover-card" {...props} />
}

function HoverCardTrigger(props: PreviewCardPrimitive.Trigger.Props) {
  return <PreviewCardPrimitive.Trigger data-slot="hover-card-trigger" {...props} />
}

function HoverCardContent({
  className,
  side = "right",
  ...props
}: Omit<PreviewCardPrimitive.Popup.Props, "className"> & { className?: string } & Pick<PreviewCardPrimitive.Positioner.Props, "side">) {
  return (
    <PreviewCardPrimitive.Portal data-slot="hover-card-portal">
      <PreviewCardPrimitive.Positioner align="end" side={side} sideOffset={8} className="isolate z-110">
        <PreviewCardPrimitive.Popup
          data-slot="hover-card-content"
          className={cx(MENU_POPOVER_SURFACE, MENU_POPUP_MOTION, "w-64 p-3 text-text-primary outline-none", className)}
          {...props}
        />
      </PreviewCardPrimitive.Positioner>
    </PreviewCardPrimitive.Portal>
  )
}

export { HoverCard, HoverCardContent, HoverCardTrigger }
