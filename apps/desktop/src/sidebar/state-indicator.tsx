import { cx } from "@/utils/cx"

export type IndicatorState = "working" | "waiting" | "unseen" | "done" | "idle"

export function StateIndicator({ state }: { state: IndicatorState }) {
  return (
    <span className="flex size-4 shrink-0 items-center justify-center" data-state={state}>
      {state === "working" ? (
        <span className="size-2.5 animate-spin rounded-full border-[1.5px] border-amber-400 border-t-transparent motion-reduce:animate-none" />
      ) : (
        <span
          className={cx(
            "size-2 rounded-full transition-colors duration-200",
            state === "waiting" && "bg-amber-400",
            state === "unseen" && "bg-sky-400",
            state === "done" && "border-[1.5px] border-emerald-400/80",
            state === "idle" && "border-[1.5px] border-foreground-icon-tertiary",
          )}
        />
      )}
    </span>
  )
}
