import { RiArrowDownSLine, RiToolsLine } from "@remixicon/react"

import { ShimmerText } from "@/components/application/agent-log/agent-log"
import { cx } from "@/utils/cx"

import { InlineRow } from "./inline-row"
import { InlineToolRow, useDisclosure, type Owner } from "./tool-row"
import { firstLine, stackSummary, type StackPart } from "./tool-parts"

function ThoughtRow({ part, live, disclosureKey }: { part: Extract<StackPart, { type: "reasoning" }>; live: boolean; disclosureKey: string }) {
  const { open, onOpenChange } = useDisclosure(disclosureKey)
  return (
    <InlineRow
      attrs={{ "data-part": "reasoning" }}
      detail={firstLine(part.text)}
      href={null}
      open={open}
      state={live ? "running" : "done"}
      verb={live ? "Thinking" : "Thought"}
      onOpenChange={onOpenChange}
    >
      <p className="text-body-2-regular whitespace-pre-wrap text-text-secondary [overflow-wrap:anywhere]">{part.text}</p>
    </InlineRow>
  )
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
        <ul className="ms-2 mt-1 flex min-w-0 flex-col gap-2.5 border-s border-separator-border py-0.5 ps-3.5" data-tool-stack-list="">
          {parts.map((part, index) => {
            const active = live && index === parts.length - 1
            return (
              <li key={part.type === "tool" ? `tool-${String(part.call)}` : `reasoning-${String(index)}`} className="min-w-0">
                {part.type === "tool" ? (
                  <InlineToolRow live={active} owner={owner} part={part} />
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
