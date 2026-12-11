import { createStore } from "@/lib/store"

export type AgentEdit = { page: number; ids: readonly string[]; at: number }

export const agentEditStore = createStore<AgentEdit | null>(null)
export const repoSignal = createStore(0)

export type ExportFormat = "png" | "svg" | "tsx" | "figma"
export const exportStore = createStore<ExportFormat | "figma-import" | null>(null)

const AGENT_EDIT_MS = 1600
let timer: ReturnType<typeof setTimeout> | undefined

export function noteAgentEdit(page: number, ids: readonly string[]) {
  agentEditStore.set({ page, ids, at: Date.now() })
  clearTimeout(timer)
  timer = setTimeout(() => {
    agentEditStore.set(null)
  }, AGENT_EDIT_MS)
}
