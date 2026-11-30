import { PlusIcon } from "@/components/animate-ui/icons/plus"

export function SectionHeader({ title, addLabel, onAdd }: { title: string; addLabel: string; onAdd: () => void }) {
  return (
    <header className="flex h-10 shrink-0 items-center justify-between px-3">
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
