import { RiAddLine, RiBookmarkLine, RiDeleteBinLine, RiShapesLine } from "@remixicon/react"
import { useState } from "react"

import { Button } from "@/components/base/buttons/button"

import { activeEntry, insertComponent, insertStarter, topSelection } from "./actions"
import { NameDialog } from "./dialogs"
import { STARTERS } from "./starters"
import { designStore, removeLibraryItem, saveComponent } from "./store"

const TILE = "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-start text-body-2-medium text-text-secondary hover:bg-background-tertiary-default hover:text-text-primary"

export function LibraryPanel() {
  const library = designStore.use((state) => state.library)
  const selection = designStore.use((state) => state.selection)
  const [saving, setSaving] = useState<{ page: number; id: string; name: string } | null>(null)
  const categories = [...new Set(STARTERS.map((starter) => starter.category))]

  const startSave = () => {
    const active = activeEntry()
    if (active === null) return
    const [root] = topSelection(active.entry, selection)
    if (root !== undefined) setSaving({ page: active.page, id: root.id, name: root.name })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 pb-2" data-design-library="">
      <div className="px-1 pb-2">
        <Button className="w-full" disabled={selection.length !== 1} leadingIcon={RiBookmarkLine} size="small" variant="secondary" onClick={startSave}>
          Save selection as component
        </Button>
      </div>
      {library.length > 0 ? (
        <section className="pb-2">
          <h3 className="px-2 pb-1 text-caption-1-semibold text-text-tertiary">Project components</h3>
          {library.map((item) => (
            <div key={item.id} className="group flex items-center gap-1">
              <button
                className={TILE}
                data-library-item={item.id}
                type="button"
                onClick={() => {
                  insertComponent(item)
                }}
              >
                <RiShapesLine aria-hidden className="shrink-0 text-accent-500" size={14} />
                <span className="truncate">{item.name}</span>
              </button>
              <button
                aria-label={`Delete ${item.name}`}
                className="flex size-6 shrink-0 items-center justify-center rounded-md text-foreground-icon-tertiary opacity-0 group-hover:opacity-100 hover:text-text-destructive"
                type="button"
                onClick={() => {
                  void removeLibraryItem(item.id)
                }}
              >
                <RiDeleteBinLine aria-hidden size={13} />
              </button>
            </div>
          ))}
        </section>
      ) : null}
      {categories.map((category) => (
        <section key={category} className="pb-2">
          <h3 className="px-2 pb-1 text-caption-1-semibold text-text-tertiary">{category}</h3>
          {STARTERS.filter((starter) => starter.category === category).map((starter) => (
            <button
              key={starter.id}
              className={TILE}
              data-starter={starter.id}
              type="button"
              onClick={() => {
                insertStarter(starter.build)
              }}
            >
              <RiAddLine aria-hidden className="shrink-0 text-foreground-icon-tertiary" size={14} />
              <span className="truncate">{starter.name}</span>
            </button>
          ))}
        </section>
      ))}
      {saving !== null ? (
        <NameDialog
          action="Save component"
          initial={saving.name}
          label="Component name"
          title="Save as component"
          onClose={() => {
            setSaving(null)
          }}
          onSubmit={(name) => {
            void saveComponent(saving.page, saving.id, name)
          }}
        />
      ) : null}
    </div>
  )
}
