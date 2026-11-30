import type { Contributions, Icon } from "../../api"

import { ClaudeMark, CopilotMark, CursorMark, GeminiMark, OpenCodeMark } from "./marks"

const programIcons: Record<string, Icon> = {
  claude: ClaudeMark,
  gemini: GeminiMark,
  agy: GeminiMark,
  opencode: OpenCodeMark,
  copilot: CopilotMark,
  cursor: CursorMark,
  "cursor-agent": CursorMark,
}

export default function programIconsMod(): Contributions {
  return { programIcons }
}
