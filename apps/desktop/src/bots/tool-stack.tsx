import { RiArrowDownSLine, RiToolsLine } from "@remixicon/react"

import { ShimmerText } from "@/components/application/agent-log/agent-log"
import { cx } from "@/utils/cx"

import { ReasoningBlock } from "./reasoning-block"
import { ToolRow, useDisclosure, type Owner } from "./tool-row"
import { stackSummary, type StackPart } from "./tool-parts"

function ThoughtRow({ part, live, disclosureKey }: { part: Extract<StackPart, { type: "reasoning" }>; live: boolean; disclosureKey: string }) {
  const { open, onOpenChange } = useDisclosure(disclosureKey)
  return <ReasoningBlock live={live} open={open} text={part.text} onOpenChange={onOpenChange} />
}

export function ToolStack({ owner, stackKey, parts, live }: { owner: Owner; stackKey: string; parts: readonly StackPart[]; live: boolean }) {
  const { open, onOpenChange } = useDisclosure(stackKey)
  const { label, running, failed } = stackSummary(parts, live)
  return (
    <div className="flex max-w-full min-w-0 flex-col gap-1" data-tool-stack="" data-tool-stack-state={running ? "running" : failed > 0 ? "failed" : "done"}>
      <button
        aria-expanded={open}
        className="group -ms-1.5 flex min-h-8 w-fit max-w-full cursor-pointer items-center gap-2 rounded-md px-1.5 text-start text-body-medium text-text-secondary outline-none transition-colors hover:bg-background-secondary-default focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        type="button"
        onClick={() => {
          onOpenChange(!open)
        }}
      >
        <RiToolsLine aria-hidden className="size-4 shrink-0 text-foreground-icon-secondary" />
        <span className="min-w-0 truncate">{running ? <ShimmerText>{label}</ShimmerText> : label}</span>
        {failed === 0 ? null : (
          <span className="shrink-0 rounded-full bg-background-tertiary-error px-2 py-0.5 text-caption-2-medium text-text-destructive" data-tool-stack-failed="">
            {failed} failed
          </span>
        )}
        <RiArrowDownSLine
          aria-hidden
          className={cx("size-4 shrink-0 text-foreground-icon-tertiary transition-transform duration-300 ease group-hover:text-foreground-icon-secondary", open && "rotate-180")}
        />
      </button>
      {open ? (
        <ul className="flex max-h-80 min-w-0 flex-col divide-y divide-separator-border overflow-y-auto rounded-xl border border-separator-border bg-background-primary-default" data-tool-stack-list="">
          {parts.map((part, index) => {
            const active = live && index === parts.length - 1
            return (
              <li key={part.type === "tool" ? `tool-${String(part.call)}` : `reasoning-${String(index)}`} className="min-w-0 px-3 py-1.5">
                {part.type === "tool" ? (
                  <ToolRow animate={false} live={active} owner={owner} part={part} />
                ) : (
                  <ThoughtRow disclosureKey={`${stackKey}:${String(index)}`} live={active} part={part} />
                )}
              </li>
            )
          })}
        </ul>
      ) : null}
    </div>
  )
}
