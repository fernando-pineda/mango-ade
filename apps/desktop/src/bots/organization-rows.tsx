import { RiArrowRightSLine, RiFolder3Line, RiFolderOpenLine } from "@remixicon/react"

import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/base/context-menu/context-menu"
import { Collapsible, CollapsibleTrigger } from "@/components/base/collapsible/collapsible"
import type { PlaceId } from "@/lib/ipc"
import { groupIndicator, type FolderEntry, type GroupEntry } from "@/sidebar/rows"
import { INDENT, ROW_START, rowClass, TreeLines } from "@/sidebar/session-row"
import { StateIndicator, type IndicatorState } from "@/sidebar/state-indicator"
import { toggleCollapsed } from "@/state/workspace"
import { cx } from "@/utils/cx"

import { GroupAvatar } from "./group-avatar"
import type { Folder, Group } from "./ipc"
import { folderDeletionStore, folderEditorStore, groupDeletionStore, groupEditorStore, moveRequestStore } from "./organization"
import { organizationDragStore, startOrganizationDrag, useDragged, useFolderDropActive } from "./organization-drag"
import { showGroup } from "./store"

export type MenuAction = { id: string; label: string; destructive?: boolean; run: () => void }

export function folderMenuActions(place: PlaceId, folder: Folder): MenuAction[] {
  return [
    {
      id: "rename",
      label: "Rename",
      run: () => {
        folderEditorStore.set({ place, folder })
      },
    },
    {
      id: "delete",
      label: "Delete folder",
      destructive: true,
      run: () => {
        folderDeletionStore.set({ place, folder })
      },
    },
  ]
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
  const Icon = collapsed ? RiFolder3Line : RiFolderOpenLine
  const dropActive = useFolderDropActive(entry.place, entry.folder.id)
  return (
    <RowMenu actions={folderMenuActions(entry.place, entry.folder)}>
      <Collapsible
        className={cx(rowClass(selected, entering), dropActive && "bg-background-tertiary-default ring-2 ring-border-focus-ring ring-inset")}
        data-drop-active={dropActive ? "true" : undefined}
        data-drop-folder={entry.folder.id}
        data-drop-place={entry.place}
        data-folder={entry.key}
        open={!collapsed}
        style={{ paddingLeft: ROW_START }}
        title={entry.folder.name}
        onOpenChange={() => {
          toggleCollapsed(rowKey)
        }}
      >
        <CollapsibleTrigger
          aria-label={collapsed ? `Expand ${entry.folder.name}` : `Collapse ${entry.folder.name}`}
          className="flex h-full min-w-0 flex-1 cursor-default items-center gap-2 text-start outline-none"
        >
          <TreeLines guides={[]} open={count > 0 && !collapsed} />
          <Icon className="shrink-0 text-foreground-icon-secondary" size={16} />
          <span className="min-w-0 flex-1 truncate">{entry.folder.name}</span>
          <span className="shrink-0 text-caption-1-regular text-text-tertiary tabular-nums">{count}</span>
          <span className="shrink-0 text-[11px] text-text-secondary">{entry.placeLabel}</span>
          <RiArrowRightSLine
            aria-hidden
            className={collapsed ? "shrink-0 text-foreground-icon-tertiary" : "shrink-0 rotate-90 text-foreground-icon-tertiary"}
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
}: {
  entry: GroupEntry
  guides: readonly boolean[]
  selected: boolean
  entering: boolean
}) {
  const { group } = entry.listed
  const dragged = useDragged(entry.key)
  return (
    <RowMenu actions={groupMenuActions(entry.place, group)}>
      <div
        className={cx(rowClass(selected, entering), dragged && "opacity-40")}
        data-drop-folder={group.folder ?? undefined}
        data-drop-place={group.folder === null ? undefined : entry.place}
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
        onPointerDown={(event) => {
          startOrganizationDrag(event, {
            place: entry.place,
            key: entry.key,
            target: { kind: "group", id: group.id, name: group.spec.name, folder: group.folder },
          })
        }}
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

export function OrganizationDragPill() {
  const drag = organizationDragStore.use((current) => current)
  if (drag === null) return null
  return (
    <div
      className="pointer-events-none fixed z-50 max-w-48 truncate rounded-xl border border-separator-border bg-background-primary-default px-2.5 py-1 text-body-2-medium text-text-primary shadow-card"
      data-drag-pill=""
      style={{ left: drag.x + 12, top: drag.y + 12 }}
    >
      {drag.source.target.name}
    </div>
  )
}
