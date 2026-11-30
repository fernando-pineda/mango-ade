import type { ComponentProps, ReactNode } from "react"

import { ChevronDownIcon } from "@/components/animate-ui/icons/chevron-down"
import { CircleCheckIcon } from "@/components/animate-ui/icons/circle-check"
import { CircleXIcon } from "@/components/animate-ui/icons/circle-x"
import { HammerIcon } from "@/components/animate-ui/icons/hammer"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { Badge } from "@/components/ui/badge"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"

export type ToolState = "running" | "done" | "failed"

export type ToolProps = ComponentProps<typeof Collapsible>

export const Tool = ({ className, ...props }: ToolProps) => (
  <Collapsible className={cn("not-prose w-full rounded-md border", className)} {...props} />
)

const STATUS: Record<ToolState, { label: string; icon: ReactNode }> = {
  running: { label: "Running", icon: <LoaderIcon animate loop size={12} /> },
  done: { label: "Completed", icon: <CircleCheckIcon className="text-emerald-400" size={12} /> },
  failed: { label: "Error", icon: <CircleXIcon className="text-destructive" size={12} /> },
}

export type ToolHeaderProps = {
  title: string
  state: ToolState
  className?: string
}

export const ToolHeader = ({ className, title, state }: ToolHeaderProps) => (
  <CollapsibleTrigger className={cn("group/tool flex w-full items-center justify-between gap-4 p-3", className)}>
    <div className="flex min-w-0 items-center gap-2">
      <HammerIcon className="shrink-0 text-muted-foreground" size={14} />
      <span className="truncate text-sm font-medium">{title}</span>
      <Badge className="gap-1.5 rounded-full text-xs" variant="secondary">
        {STATUS[state].icon}
        {STATUS[state].label}
      </Badge>
    </div>
    <ChevronDownIcon className="shrink-0 text-muted-foreground transition-transform group-data-[panel-open]/tool:rotate-180" size={14} />
  </CollapsibleTrigger>
)

export type ToolContentProps = ComponentProps<typeof CollapsibleContent>

export const ToolContent = ({ className, ...props }: ToolContentProps) => (
  <CollapsibleContent className={cn("border-t text-popover-foreground outline-none", className)} {...props} />
)

export type ToolInputProps = ComponentProps<"div"> & {
  input: unknown
}

export const ToolInput = ({ className, input, ...props }: ToolInputProps) => (
  <div className={cn("space-y-2 overflow-hidden p-4", className)} {...props}>
    <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Parameters</h4>
    <pre className="overflow-x-auto rounded-md bg-muted/50 p-3 font-mono text-xs">{JSON.stringify(input, null, 2)}</pre>
  </div>
)

export type ToolOutputProps = ComponentProps<"div"> & {
  output: ReactNode
  errorText: string | undefined
}

export const ToolOutput = ({ className, output, errorText, ...props }: ToolOutputProps) => (
  <div className={cn("space-y-2 p-4", className)} {...props}>
    <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{errorText === undefined ? "Result" : "Error"}</h4>
    <div
      className={cn(
        "overflow-x-auto rounded-md text-xs",
        errorText === undefined ? "bg-muted/50 text-foreground" : "bg-destructive/10 p-3 text-destructive",
      )}
    >
      {errorText ?? output}
    </div>
  </div>
)
