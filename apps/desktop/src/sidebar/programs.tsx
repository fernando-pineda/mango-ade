import { createElement } from "react"

import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { ClaudeMark, CopilotMark, CursorMark, GeminiMark, OpenCodeMark } from "@/components/brand/program-marks"

type Mark = (props: { size: number }) => React.ReactNode

const MARKS: ReadonlyMap<string, Mark> = new Map<string, Mark>([
  ["claude", ClaudeMark],
  ["gemini", GeminiMark],
  ["agy", GeminiMark],
  ["opencode", OpenCodeMark],
  ["copilot", CopilotMark],
  ["cursor", CursorMark],
  ["cursor-agent", CursorMark],
])

export function ProgramIcon({ program, size }: { program: string | null; size: number }) {
  const mark = program === null ? undefined : MARKS.get(program)
  return mark ? createElement(mark, { size }) : <TerminalIcon size={size} />
}
