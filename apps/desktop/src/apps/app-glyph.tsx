import { RiApps2Line } from "@remixicon/react"

import { cx } from "@/utils/cx"

import type { App } from "./ipc"

export function AppGlyph({ app, size = "md", className }: { app: App; size?: "sm" | "md" | "lg"; className?: string }) {
  return (
    <span
      aria-hidden
      className={cx(
        "flex shrink-0 items-center justify-center rounded-lg bg-background-tertiary-default text-foreground-icon-secondary",
        size === "sm" && "size-5 text-[12px]",
        size === "md" && "size-7 text-[15px]",
        size === "lg" && "size-11 rounded-xl text-[22px]",
        className,
      )}
    >
      {app.icon === "" ? <RiApps2Line className={size === "lg" ? "size-6" : "size-4"} /> : app.icon}
    </span>
  )
}
