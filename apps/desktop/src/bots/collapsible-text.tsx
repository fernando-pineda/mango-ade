import { useId, useState, type ReactNode } from "react"

import { ChevronDownIcon } from "@/components/animate-ui/icons/chevron-down"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export const COLLAPSIBLE_TEXT_MAX_LINES = 16
export const COLLAPSIBLE_TEXT_MAX_CHARS = 1200

function countTextLines(text: string): number {
  if (text.length === 0) return 0
  let lines = 1
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) lines += 1
  }
  return lines
}

export function shouldCollapseText(text: string): boolean {
  if (text.length === 0) return false
  if (text.length > COLLAPSIBLE_TEXT_MAX_CHARS) return true
  return countTextLines(text) > COLLAPSIBLE_TEXT_MAX_LINES
}

export function CollapsibleText({
  text,
  children,
  collapsedMaxHeightClass = "max-h-56",
  fadeClassName = "from-background",
  buttonContainerClassName,
}: {
  text: string
  children: ReactNode
  collapsedMaxHeightClass?: string
  fadeClassName?: string
  buttonContainerClassName?: string
}) {
  const [expanded, setExpanded] = useState(false)
  const contentId = useId()
  const collapsible = shouldCollapseText(text)
  const collapsed = collapsible && !expanded

  return (
    <div
      className="min-w-0"
      data-collapsible={collapsible ? "true" : "false"}
      data-expanded={expanded ? "true" : "false"}
      data-slot="collapsible-text"
    >
      <div
        className={cn("relative min-w-0 select-text", collapsed && [collapsedMaxHeightClass, "overflow-hidden"])}
        data-slot="collapsible-text-body"
        id={contentId}
      >
        {children}
        {collapsed ? (
          <div
            aria-hidden="true"
            className={cn("pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t to-transparent", fadeClassName)}
            data-slot="collapsible-text-fade"
          />
        ) : null}
      </div>
      {collapsible ? (
        <div className={cn("mt-1.5 flex items-center", buttonContainerClassName)}>
          <Button
            aria-controls={contentId}
            aria-expanded={expanded}
            className="h-6 gap-1 px-2 text-xs text-muted-foreground hover:bg-foreground/10 hover:text-foreground select-none"
            data-slot="collapsible-text-toggle"
            size="xs"
            type="button"
            variant="ghost"
            onClick={() => {
              setExpanded((current) => !current)
            }}
          >
            <span>{expanded ? "Show less" : "Show more"}</span>
            <span
              aria-hidden="true"
              className={cn("inline-flex transition-transform duration-150", expanded && "rotate-180")}
            >
              <ChevronDownIcon size={12} />
            </span>
          </Button>
        </div>
      ) : null}
    </div>
  )
}