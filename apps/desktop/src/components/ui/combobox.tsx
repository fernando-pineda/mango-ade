import type { ReactNode } from "react"
import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox"

import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { cn } from "@/lib/utils"

const Combobox = ComboboxPrimitive.Root

function ComboboxInput({
  leadingSlot,
  ...props
}: ComboboxPrimitive.Input.Props & { leadingSlot?: ReactNode }) {
  if (leadingSlot !== undefined && leadingSlot !== null && leadingSlot !== false) {
    return (
      <InputGroup>
        <InputGroupAddon align="inline-start">{leadingSlot}</InputGroupAddon>
        <ComboboxPrimitive.Input render={<InputGroupInput />} {...props} />
      </InputGroup>
    )
  }

  return <ComboboxPrimitive.Input data-slot="combobox-input" render={<Input />} {...props} />
}

function ComboboxTrigger({ className, ...props }: ComboboxPrimitive.Trigger.Props) {
  return (
    <ComboboxPrimitive.Trigger
      data-slot="combobox-trigger"
      className={cn(
        "flex min-h-11 w-full items-center gap-2 rounded-xl border bg-input/30 px-3 text-left outline-hidden transition-colors duration-150 hover:bg-accent/60 focus-visible:border-ring data-popup-open:border-ring",
        className,
      )}
      {...props}
    />
  )
}

function ComboboxSearch({ className, ...props }: ComboboxPrimitive.Input.Props) {
  return (
    <ComboboxPrimitive.Input
      data-slot="combobox-search"
      className={cn("h-9 w-full min-w-0 bg-transparent outline-hidden placeholder:text-muted-foreground", className)}
      {...props}
    />
  )
}

function ComboboxContent({
  className,
  anchor,
  ...props
}: ComboboxPrimitive.Popup.Props & Pick<ComboboxPrimitive.Positioner.Props, "anchor">) {
  return (
    <ComboboxPrimitive.Portal>
      <ComboboxPrimitive.Positioner side="bottom" sideOffset={6} align="start" anchor={anchor} className="isolate z-50">
        <ComboboxPrimitive.Popup
          data-slot="combobox-content"
          className={cn(
            "group/combobox-content max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) origin-(--transform-origin) overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-lg duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            className,
          )}
          {...props}
        />
      </ComboboxPrimitive.Positioner>
    </ComboboxPrimitive.Portal>
  )
}

function ComboboxList({ className, ...props }: ComboboxPrimitive.List.Props) {
  return (
    <ComboboxPrimitive.List
      data-slot="combobox-list"
      className={cn("scroll-py-1 overflow-y-auto overscroll-contain p-1 data-empty:p-0", className)}
      {...props}
    />
  )
}

function ComboboxItem({ className, ...props }: ComboboxPrimitive.Item.Props) {
  return (
    <ComboboxPrimitive.Item
      data-slot="combobox-item"
      className={cn(
        "flex w-full cursor-default items-center gap-2 rounded-md px-2 outline-hidden transition-colors duration-100 select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50",
        className,
      )}
      {...props}
    />
  )
}

function ComboboxEmpty({ className, ...props }: ComboboxPrimitive.Empty.Props) {
  return (
    <ComboboxPrimitive.Empty
      data-slot="combobox-empty"
      className={cn("px-2 py-3 text-muted-foreground empty:hidden", className)}
      {...props}
    />
  )
}

export { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxSearch, ComboboxTrigger }
