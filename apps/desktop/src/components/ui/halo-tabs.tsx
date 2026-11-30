import type { ComponentProps } from "react"
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"

import { cn } from "@/lib/utils"

export function HaloTabs({ className, ...props }: ComponentProps<typeof TabsPrimitive.Root>) {
  return <TabsPrimitive.Root {...props} className={cn("flex min-h-0 flex-col", className)} data-slot="halo-tabs" />
}

export function HaloTabsList({ className, ...props }: ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      {...props}
      className={cn("relative flex w-full min-w-0 items-center gap-6 border-border/50 border-b pb-px", className)}
      data-slot="halo-tabs-list"
    />
  )
}

export function HaloTabsTrigger({ className, ...props }: ComponentProps<typeof TabsPrimitive.Tab>) {
  return (
    <TabsPrimitive.Tab
      {...props}
      className={cn(
        "relative z-1 inline-flex min-h-9 items-center justify-center whitespace-nowrap rounded-md px-3 py-2",
        "font-medium text-muted-foreground text-sm tracking-tight antialiased",
        "outline-none transition-colors duration-200 ease-out",
        "focus-visible:ring-2 focus-visible:ring-ring/35 focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        "disabled:pointer-events-none disabled:opacity-50",
        "data-active:bg-transparent data-active:text-foreground",
        className,
      )}
      data-slot="halo-tabs-trigger"
    />
  )
}

export function HaloTabsIndicator({ className, ...props }: ComponentProps<typeof TabsPrimitive.Indicator>) {
  return (
    <TabsPrimitive.Indicator
      {...props}
      className={cn(
        "pointer-events-none absolute z-0 -bottom-px left-(--active-tab-left) h-0.5 w-(--active-tab-width) rounded-none shadow-[0_0_12px_rgba(121,40,202,0.35),0_0_24px_rgba(0,212,255,0.2)] transition-[left,width] duration-300 ease-out [background:linear-gradient(90deg,transparent_0%,rgba(255,0,128,0.85)_18%,rgba(121,40,202,0.92)_50%,rgba(0,212,255,0.88)_82%,transparent_100%)] motion-reduce:transition-none",
        className,
      )}
      data-slot="halo-tabs-indicator"
    />
  )
}

export function HaloTabsContent({ className, ...props }: ComponentProps<typeof TabsPrimitive.Panel>) {
  return (
    <TabsPrimitive.Panel
      {...props}
      className={cn("min-h-0 w-full min-w-0 text-foreground outline-none", className)}
      data-slot="halo-tabs-content"
    />
  )
}
