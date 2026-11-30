import { Progress as ProgressPrimitive } from "@base-ui/react/progress"
import { motion, useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"

const layoutSpring = {
  type: "spring" as const,
  bounce: 0.12,
  damping: 34,
  stiffness: 420,
}

export function HaloProgress({ className, value, max = 100, ...rootProps }: Omit<ProgressPrimitive.Root.Props, "children">) {
  const reduceMotion = useReducedMotion() ?? false
  const fraction = value === null || max <= 0 ? 0 : Math.min(1, Math.max(0, value / max))

  return (
    <ProgressPrimitive.Root className={cn("flex w-full", className)} max={max} value={value} {...rootProps}>
      <ProgressPrimitive.Track
        className={cn(
          "relative h-1.5 w-full overflow-hidden rounded-full border border-border/80",
          "shadow-[0_1px_0_rgba(255,255,255,0.05)_inset,0_2px_10px_rgba(0,0,0,0.35)] backdrop-blur-md backdrop-saturate-150",
        )}
        style={{
          background:
            "linear-gradient(to bottom, color-mix(in oklch, var(--muted) 55%, transparent) 0%, color-mix(in oklch, var(--muted) 40%, transparent) 100%)",
        }}
      >
        <motion.div
          animate={{ scaleX: fraction }}
          aria-hidden
          className="absolute inset-y-0 left-0 h-full w-full origin-left rounded-[inherit] bg-gradient-to-b from-primary to-primary/85 shadow-[0_1px_0_rgba(255,255,255,0.2)_inset]"
          initial={false}
          transition={reduceMotion ? { duration: 0 } : layoutSpring}
        />
      </ProgressPrimitive.Track>
    </ProgressPrimitive.Root>
  )
}
