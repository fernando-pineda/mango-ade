import { memo, useState, type ComponentProps } from "react"
import { Streamdown } from "streamdown"

import { ChevronDownIcon } from "@/components/animate-ui/icons/chevron-down"
import { SparklesIcon } from "@/components/animate-ui/icons/sparkles"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"

import { Shimmer } from "./shimmer"

export type ReasoningProps = Omit<ComponentProps<typeof Collapsible>, "open" | "onOpenChange"> & {
  isStreaming: boolean
  text: string
}

export const Reasoning = memo(({ className, isStreaming, text, ...props }: ReasoningProps) => {
  const [chosen, setChosen] = useState<boolean | null>(null)
  const open = chosen ?? isStreaming
  return (
    <Collapsible className={cn("not-prose", className)} open={open} onOpenChange={setChosen} {...props}>
      <CollapsibleTrigger className="flex w-full items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground">
        <SparklesIcon animate={isStreaming} loop={isStreaming} size={14} />
        {isStreaming ? <Shimmer duration={1}>Thinking…</Shimmer> : <span>Thought</span>}
        <ChevronDownIcon className={cn("transition-transform", open ? "rotate-180" : "rotate-0")} size={14} />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-3 border-l-2 pl-3 text-sm text-muted-foreground">
        <Streamdown>{text}</Streamdown>
      </CollapsibleContent>
    </Collapsible>
  )
})

Reasoning.displayName = "Reasoning"
