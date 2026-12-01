import { ChevronDownIcon } from "@/components/animate-ui/icons/chevron-down"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

import { DEFAULT_EFFORT, type EffortChoice } from "./effort"

export function ThinkingLevelMenuItems({
  choices,
  value,
  onChange,
}: {
  choices: readonly EffortChoice[]
  value: string
  onChange: (effort: string | null) => void
}) {
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel className="px-3 py-1.5 text-[11px] font-medium tracking-wide text-muted-foreground">
        Thinking level
      </DropdownMenuLabel>
      <DropdownMenuSeparator className="mx-1.5 my-1 bg-white/[0.08]" />
      <DropdownMenuRadioGroup
        value={value}
        onValueChange={(next) => {
          if (typeof next !== "string") return
          onChange(next === DEFAULT_EFFORT ? null : next)
        }}
      >
        {choices.map((option) => (
          <DropdownMenuRadioItem
            key={option.value}
            className="items-center rounded-xl py-2 pr-9 pl-3 focus:bg-white/[0.08] data-highlighted:bg-white/[0.08]"
            data-effort-option={option.value}
            value={option.value}
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[13px] font-medium text-foreground">{option.label}</span>
              <span className="text-[11.5px] leading-snug text-muted-foreground">{option.description}</span>
            </div>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuGroup>
  )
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
    <DropdownMenu defaultOpen={defaultOpen}>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label="Thinking level"
            className="group/effort h-8 gap-1 rounded-full px-3 text-[13px] font-medium text-foreground/85 hover:bg-white/[0.08] hover:text-foreground aria-expanded:bg-white/[0.1]"
            data-effort-trigger=""
            disabled={disabled}
            size="sm"
            type="button"
            variant="ghost"
          />
        }
      >
        <span>{currentLabel ?? "Default"}</span>
        <ChevronDownIcon
          className="text-muted-foreground transition-transform duration-150 group-aria-expanded/effort:rotate-180"
          size={14}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-64 rounded-2xl border border-white/[0.1] bg-[#25262a] p-1.5 shadow-2xl"
        side="top"
        sideOffset={10}
      >
        <ThinkingLevelMenuItems choices={choices} value={value} onChange={onChange} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
