import { Heading, IconButton } from "rift-ds"

import { cn } from "@/lib/utils"

export function SectionHeader({
  title,
  addLabel,
  className,
  onAdd,
}: {
  title: string
  addLabel: string
  className?: string
  onAdd: () => void
}) {
  return (
    <div className={cn("flex h-10 shrink-0 items-center justify-between px-3", className)}>
      <Heading level={2} tier="title-body">
        {title}
      </Heading>
      <IconButton icon="add" label={addLabel} size="compact" variant="tertiary" onClick={onAdd} />
    </div>
  )
}
