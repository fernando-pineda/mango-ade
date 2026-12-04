import { Heading, IconButton } from "rift-ds"

import "./sidebar.css"

export function SectionHeader({
  title,
  addLabel,
  onAdd,
}: {
  title: string
  addLabel: string
  onAdd: () => void
}) {
  return (
    <div className="sidebar-section-header">
      <Heading level={2} tier="title-body">
        {title}
      </Heading>
      <IconButton icon="add" label={addLabel} size="compact" variant="tertiary" onClick={onAdd} />
    </div>
  )
}
