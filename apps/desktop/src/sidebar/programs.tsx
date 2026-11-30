import { createElement } from "react"

import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { modsStore } from "@/mods/store"

export function ProgramIcon({ program, size }: { program: string | null; size: number }) {
  const icons = modsStore.use((state) => state.programIcons)
  const mark = program === null ? undefined : icons.get(program)
  return mark ? createElement(mark, { size }) : <TerminalIcon size={size} />
}
