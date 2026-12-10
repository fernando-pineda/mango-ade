import type { ReactNode } from "react"

export function WorkspaceHeader({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 px-4" data-tauri-drag-region>
      <h1 className="min-w-0 flex-1 truncate text-headline-medium text-text-primary">{title}</h1>
      {children}
    </header>
  )
}
