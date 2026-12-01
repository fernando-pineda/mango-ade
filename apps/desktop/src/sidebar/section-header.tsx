import { PlusIcon } from "@/components/animate-ui/icons/plus"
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
    <header className={cn("flex h-10 shrink-0 items-center justify-between px-3", className)}>
      <span className="font-medium">{title}</span>
      <button
        aria-label={addLabel}
        className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
        type="button"
        onClick={onAdd}
      >
        <PlusIcon animateOnHover size={14} />
      </button>
    </header>
  )
}
