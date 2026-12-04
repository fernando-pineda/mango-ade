import { Button, DropdownMenu, type DropdownMenuEntry } from "rift-ds"

import { DEFAULT_EFFORT, type EffortChoice } from "./effort"

export function thinkingLevelItems(
  choices: readonly EffortChoice[],
  value: string,
  onChange: (effort: string | null) => void,
): DropdownMenuEntry[] {
  return [
    {
      type: "group",
      label: "Thinking level",
      items: choices.map((option) => ({
        label: option.label,
        description: option.description,
        selected: option.value === value,
        onClick: () => {
          onChange(option.value === DEFAULT_EFFORT ? null : option.value)
        },
      })),
    },
  ]
}

export function ThinkingLevelMenu({
  choices,
  value,
  currentLabel,
  disabled,
  defaultOpen,
  onChange,
}: {
  choices: readonly EffortChoice[]
  value: string
  currentLabel: string | null
  disabled: boolean
  defaultOpen?: boolean
  onChange: (effort: string | null) => void
}) {
  return (
    <DropdownMenu
      align="end"
      defaultOpen={defaultOpen}
      items={thinkingLevelItems(choices, value, onChange)}
      trigger={
        <Button
          aria-label="Thinking level"
          data-effort-trigger=""
          disabled={disabled}
          iconRight="expand_more"
          label={currentLabel ?? "Default"}
          size="compact"
          variant="tertiary"
        />
      }
    />
  )
}
