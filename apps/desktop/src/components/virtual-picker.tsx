import { useVirtualizer } from "@tanstack/react-virtual"
import { useRef, type ReactNode } from "react"

import { SearchIcon } from "@/components/animate-ui/icons/search"
import { Combobox, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"

const ITEM_HEIGHT = 32

export function VirtualPicker<T>({
  items,
  itemKey,
  itemLabel,
  query,
  onQueryChange,
  onPick,
  label,
  placeholder,
  empty,
  before,
  after,
  children,
}: {
  items: readonly T[]
  itemKey: (item: T) => string
  itemLabel: (item: T) => string
  query: string
  onQueryChange: (query: string) => void
  onPick: (item: T | null) => void
  label: string
  placeholder: string
  empty: string
  before?: ReactNode
  after?: ReactNode
  children: (item: T) => ReactNode
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ITEM_HEIGHT,
    overscan: 8,
  })

  return (
    <Combobox<T>
      autoHighlight
      inline
      open
      virtualized
      filter={null}
      inputValue={query}
      isItemEqualToValue={(a, b) => itemKey(a) === itemKey(b)}
      itemToStringLabel={itemLabel}
      items={items}
      value={null}
      onInputValueChange={onQueryChange}
      onItemHighlighted={(item, details) => {
        if (item && details.reason === "keyboard") virtualizer.scrollToIndex(details.index)
      }}
      onValueChange={onPick}
    >
      <div className="flex flex-col gap-2">
        {before}
        <ComboboxInput
          autoFocus
          aria-label={label}
          leadingSlot={<SearchIcon className="text-muted-foreground" size={14} />}
          placeholder={placeholder}
        />
        <ComboboxEmpty>{empty}</ComboboxEmpty>
        <ComboboxList ref={scroller} className="max-h-80 p-0">
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((virtual) => {
              const item = items[virtual.index]
              if (item === undefined) return null
              return (
                <ComboboxItem
                  key={itemKey(item)}
                  className="absolute inset-x-0 top-0"
                  index={virtual.index}
                  style={{ height: virtual.size, transform: `translateY(${String(virtual.start)}px)` }}
                  value={item}
                >
                  {children(item)}
                </ComboboxItem>
              )
            })}
          </div>
        </ComboboxList>
        {after}
      </div>
    </Combobox>
  )
}
