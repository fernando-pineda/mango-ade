import type { ReactNode } from "react"
import type { BadgeTone } from "@/data/homepage"
import { cn } from "@/lib/cn"

const TONE_CLASSES: Record<BadgeTone, string> = {
  orange:
    "bg-orange-100 text-orange-500 shadow-[inset_0_0_0_1px_rgba(249,115,22,0.14),0_2px_6px_-2px_rgba(249,115,22,0.25)] dark:bg-orange-950/90 dark:text-orange-400 dark:shadow-(--custom-shadow)",
  emerald:
    "bg-emerald-100 text-emerald-500 shadow-[inset_0_0_0_1px_rgba(16,185,129,0.14),0_2px_6px_-2px_rgba(16,185,129,0.25)] dark:bg-emerald-950/90 dark:text-emerald-400 dark:shadow-(--custom-shadow)",
  violet:
    "bg-violet-100 text-violet-500 shadow-[inset_0_0_0_1px_rgba(139,92,246,0.14),0_2px_6px_-2px_rgba(139,92,246,0.25)] dark:bg-violet-950/90 dark:text-violet-400 dark:shadow-(--custom-shadow)",
  sky:
    "bg-sky-100 text-sky-500 shadow-[inset_0_0_0_1px_rgba(14,165,233,0.14),0_2px_6px_-2px_rgba(14,165,233,0.25)] dark:bg-sky-950/90 dark:text-sky-400 dark:shadow-(--custom-shadow)",
  amber:
    "bg-amber-100 text-amber-500 shadow-[inset_0_0_0_1px_rgba(245,158,11,0.14),0_2px_6px_-2px_rgba(245,158,11,0.25)] dark:bg-amber-950/90 dark:text-amber-400 dark:shadow-(--custom-shadow)",
  fuchsia:
    "bg-fuchsia-100 text-fuchsia-500 shadow-[inset_0_0_0_1px_rgba(217,70,239,0.14),0_2px_6px_-2px_rgba(217,70,239,0.25)] dark:bg-fuchsia-950/90 dark:text-fuchsia-400 dark:shadow-(--custom-shadow)",
  rose:
    "bg-rose-100 text-rose-500 shadow-[inset_0_0_0_1px_rgba(244,63,94,0.14),0_2px_6px_-2px_rgba(244,63,94,0.25)] dark:bg-rose-950/90 dark:text-rose-400 dark:shadow-(--custom-shadow)",
}

interface FeatureBadgeProps {
  readonly tone: BadgeTone
  readonly children: ReactNode
  readonly className?: string
}

export function FeatureBadge({ tone, children, className }: FeatureBadgeProps) {
  return (
    <span
      className={cn(
        "grid size-4.5 shrink-0 place-items-center rounded-[5px] p-0.5 [&>svg]:size-3",
        TONE_CLASSES[tone],
        className,
      )}
    >
      {children}
    </span>
  )
}
