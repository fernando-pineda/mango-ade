import { RiArrowRightSLine, RiFolder3Line, RiFolderOpenLine } from "@remixicon/react"
import { AnimatePresence, motion, useMotionValue } from "motion/react"
import { useContext, useEffect, useState, type ReactNode } from "react"

import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/base/context-menu/context-menu"
import { Collapsible, CollapsibleTrigger } from "@/components/base/collapsible/collapsible"
import type { PlaceId } from "@/lib/ipc"
import { folderPlaceLabel, groupIndicator, ROOT, type FolderEntry, type GroupEntry } from "@/sidebar/rows"
import { INDENT, ROW_START, rowClass, TreeLines } from "@/sidebar/session-row"
import { StateIndicator, type IndicatorState } from "@/sidebar/state-indicator"
import { toggleCollapsed } from "@/state/workspace"
import { cx } from "@/utils/cx"

import { BotAvatar } from "./bot-avatar"
import { GroupAvatar } from "./group-avatar"
import type { Group } from "./ipc"
import { folderDeletionStore, folderEditorStore, groupDeletionStore, groupEditorStore, moveRequestStore } from "./organization"
import {
  dragName,
  dragPointerStore,
  DragSurfaceContext,
  FOLDERS,
  ROW_SPRING,
  sidebarDragStore,
  startSidebarDrag,
  useDragged,
  useFolderDropActive,
  type DragItem,
  type SidebarDrag,
} from "./organization-drag"
import { showGroup } from "./store"

export type MenuAction = { id: string; label: string; destructive?: boolean; run: () => void }

export const DRAG_SLOT = "bg-background-tertiary-default/60 outline-1 -outline-offset-1 outline-dashed outline-border-focus-ring [&>*]:opacity-30"

export function folderMenuActions(entry: FolderEntry): MenuAction[] {
  return [
    {
      id: "rename",
      label: "Rename",
      run: () => {
        folderEditorStore.set({ place: entry.folders[0]?.place ?? null, folder: entry })
      },
    },
    {
      id: "delete",
      label: "Delete folder",
      destructive: true,
      run: () => {
        folderDeletionStore.set(entry)
      },
    },
  ]
}

export function useEnteringKeys(keys: ReadonlySet<string>): ReadonlySet<string> {
  const [shownKeys, setShownKeys] = useState(keys)
  const [entering, setEntering] = useState<ReadonlySet<string>>(new Set())
  if (shownKeys !== keys) {
    setEntering(new Set([...keys].filter((key) => !shownKeys.has(key))))
    setShownKeys(keys)
  }
  return entering
}

export function RowPresence({ keys, children }: { keys: ReadonlySet<string>; children: ReactNode }) {
  return (
    <AnimatePresence custom={keys} initial={false}>
      {children}
    </AnimatePresence>
  )
}

export function MotionRow({ rowKey, y, height, children }: { rowKey: string; y: number; height: number; children: ReactNode }) {
  return (
    <motion.div
      animate={{ y }}
      className="absolute inset-x-0 top-0"
      data-row-key={rowKey}
      exit="gone"
      initial={false}
      style={{ height }}
      transition={ROW_SPRING}
      variants={{
        gone: (live: ReadonlySet<string>) => (live.has(rowKey) ? { opacity: 1, transition: { duration: 0 } } : { opacity: 0, transition: { duration: 0.14 } }),
      }}
    >
      {children}
    </motion.div>
  )
}

export function useStartDrag(item: DragItem): (event: React.PointerEvent<HTMLElement>) => void {
  const surface = useContext(DragSurfaceContext)
  return (event) => {
    startSidebarDrag(event, item, surface())
  }
}

export function groupMenuActions(place: PlaceId, group: Group): MenuAction[] {
  return [
    {
      id: "settings",
      label: "Group settings",
      run: () => {
        groupEditorStore.set({ place, group })
      },
    },
    {
      id: "move",
      label: "Move to folder…",
      run: () => {
        moveRequestStore.set({ place, target: { kind: "group", id: group.id, name: group.spec.name, folder: group.folder } })
      },
    },
    {
      id: "delete",
      label: "Delete group",
      destructive: true,
      run: () => {
        groupDeletionStore.set({ place, group })
      },
    },
  ]
}

function RowMenu({ actions, children }: { actions: readonly MenuAction[]; children: React.ReactNode }) {
  return (
    <ContextMenu>
      <ContextMenuTrigger className="block h-full">{children}</ContextMenuTrigger>
      <ContextMenuContent>
        {actions.map((action) => (
          <ContextMenuItem key={action.id} variant={action.destructive ? "destructive" : undefined} onClick={action.run}>
            {action.label}
          </ContextMenuItem>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function FolderRow({
  entry,
  rowKey,
  count,
  collapsed,
  indicator,
  selected,
  entering,
}: {
  entry: FolderEntry
  rowKey: string
  count: number
  collapsed: boolean
  indicator: IndicatorState
  selected: boolean
  entering: boolean
}) {
  const dropActive = useFolderDropActive(rowKey)
  const dragged = useDragged(rowKey)
  const start = useStartDrag({ kind: "folder", rowKey, container: FOLDERS, entry })
  const Icon = collapsed && !dropActive ? RiFolder3Line : RiFolderOpenLine
  return (
    <RowMenu actions={folderMenuActions(entry)}>
      <Collapsible
        className={cx(
          rowClass(selected, entering),
          "transition-[background-color,box-shadow,scale] duration-200 ease-out motion-reduce:transition-none",
          dropActive && "scale-[1.02] bg-background-tertiary-default ring-2 ring-border-focus-ring ring-inset",
          dragged && DRAG_SLOT,
        )}
        data-drop-active={dropActive ? "true" : undefined}
        data-dragging={dragged ? "true" : undefined}
        data-folder={entry.key}
        open={!collapsed}
        style={{ paddingLeft: ROW_START }}
        title={entry.name}
        onOpenChange={() => {
          toggleCollapsed(rowKey)
        }}
        onPointerDown={start}
      >
        <CollapsibleTrigger
          aria-label={collapsed ? `Expand ${entry.name}` : `Collapse ${entry.name}`}
          className="flex h-full min-w-0 flex-1 cursor-default items-center gap-2 text-start outline-none"
        >
          <TreeLines guides={[]} open={count > 0 && !collapsed} />
          <Icon className={cx("shrink-0 text-foreground-icon-secondary transition-colors duration-200", dropActive && "text-foreground-icon-primary")} size={16} />
          <span className="min-w-0 flex-1 truncate">{entry.name}</span>
          <span className="shrink-0 text-caption-1-regular text-text-tertiary tabular-nums">{count}</span>
          <span className="max-w-20 shrink-0 truncate text-[11px] text-text-secondary">{folderPlaceLabel(entry)}</span>
          <RiArrowRightSLine
            aria-hidden
            className={cx("shrink-0 text-foreground-icon-tertiary transition-transform duration-200 ease-out motion-reduce:transition-none", !collapsed && "rotate-90")}
            data-chevron=""
            size={12}
          />
        </CollapsibleTrigger>
        <StateIndicator state={indicator} />
      </Collapsible>
    </RowMenu>
  )
}

export function GroupRow({
  entry,
  guides,
  selected,
  entering,
  container = ROOT,
}: {
  entry: GroupEntry
  guides: readonly boolean[]
  selected: boolean
  entering: boolean
  container?: string
}) {
  const { group } = entry.listed
  const dragged = useDragged(entry.key)
  const start = useStartDrag({ kind: "group", rowKey: entry.key, container, entry })
  return (
    <RowMenu actions={groupMenuActions(entry.place, group)}>
      <div
        className={cx(rowClass(selected, entering), dragged && DRAG_SLOT)}
        data-dragging={dragged ? "true" : undefined}
        data-group={entry.key}
        data-group-replying={entry.listed.replying.length > 0 ? "true" : undefined}
        role="button"
        style={{ paddingLeft: ROW_START + guides.length * INDENT }}
        tabIndex={0}
        title={group.spec.name}
        onClick={() => {
          showGroup(entry.place, group.id)
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault()
            showGroup(entry.place, group.id)
          }
        }}
        onPointerDown={start}
      >
        <TreeLines guides={guides} open={false} />
        <GroupAvatar avatars={entry.members.map((member) => member.listed.bot.spec.avatar)} size={18} />
        <span className="min-w-0 flex-1 truncate">{group.spec.name}</span>
        <span className="shrink-0 text-[11px] text-text-secondary">{entry.placeLabel}</span>
        <StateIndicator state={groupIndicator(entry)} />
      </div>
    </RowMenu>
  )
}

function DragIcon({ item }: { item: DragItem }) {
  if (item.kind === "bot") return <BotAvatar avatar={item.entry.listed.bot.spec.avatar} size={18} still />
  if (item.kind === "group") return <GroupAvatar avatars={item.entry.members.map((member) => member.listed.bot.spec.avatar)} size={18} />
  return <RiFolderOpenLine className="shrink-0 text-foreground-icon-secondary" size={16} />
}

function DragCard({ drag }: { drag: SidebarDrag }) {
  const { offsetX, offsetY } = drag.grab
  const x = useMotionValue(dragPointerStore.get().x - offsetX)
  const y = useMotionValue(dragPointerStore.get().y - offsetY)
  useEffect(
    () =>
      dragPointerStore.subscribe(() => {
        const pointer = dragPointerStore.get()
        x.set(pointer.x - offsetX)
        y.set(pointer.y - offsetY)
      }),
    [x, y, offsetX, offsetY],
  )
  const label = drag.item.kind === "folder" ? folderPlaceLabel(drag.item.entry) : drag.item.entry.placeLabel
  return (
    <motion.div className="pointer-events-none fixed top-0 left-0 z-50" data-drag-overlay="" style={{ width: drag.grab.width, height: drag.grab.height, x, y }}>
      <motion.div
        animate={drag.target?.into === true ? { scale: 0.88, opacity: 0.92, x: 28, y: 18 } : { scale: 1.03, opacity: 1, x: 0, y: 0 }}
        className="flex h-full items-center gap-2 rounded-xl border border-separator-border bg-background-primary-default px-2 text-body-2-medium text-text-primary shadow-card"
        exit={{ scale: 0.98, opacity: 0, transition: { duration: 0.12 } }}
        initial={{ scale: 1, opacity: 0.7 }}
        transition={ROW_SPRING}
      >
        <DragIcon item={drag.item} />
        <span className="min-w-0 flex-1 truncate">{dragName(drag.item)}</span>
        <span className="max-w-20 shrink-0 truncate text-[11px] text-text-secondary">{label}</span>
      </motion.div>
    </motion.div>
  )
}

export function SidebarDragOverlay() {
  const drag = sidebarDragStore.use((current) => current)
  return <AnimatePresence>{drag === null ? null : <DragCard key={drag.item.rowKey} drag={drag} />}</AnimatePresence>
}
