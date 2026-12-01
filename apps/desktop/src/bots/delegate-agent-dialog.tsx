import { useState } from "react"

import { SendIcon } from "@/components/animate-ui/icons/send"
import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { HaloButton } from "@/components/ui/halo-button"
import { HaloTextarea } from "@/components/ui/halo-input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { PlaceId } from "@/lib/ipc"
import { placesStore, type SessionEntry } from "@/state/places"

function topLevelAgents(sessions: ReadonlyMap<string, SessionEntry>, place: PlaceId): SessionEntry[] {
  return [...sessions.values()]
    .filter((entry) => entry.place === place && entry.parentKey === null && entry.session.running)
    .toSorted((a, b) => a.session.id - b.session.id)
}

export function formatDelegationMessage(agent: { id: number; name: string }, task: string): string {
  const label = agent.name.trim() === "" ? `#${String(agent.id)}` : `"${agent.name}" (session #${String(agent.id)})`
  return `Delegate to agent ${label} using prompt_agent without blocking: ${task.trim()}`
}

export function DelegateAgentButton({
  place,
  busy,
  onDelegate,
}: {
  place: PlaceId
  busy: boolean
  onDelegate: (message: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [selectedId, setSelectedId] = useState<string>("")
  const [task, setTask] = useState("")
  const sessions = placesStore.use((state) => state.sessions)
  const agents = topLevelAgents(sessions, place)
  const activeAgent = agents.find((entry) => String(entry.session.id) === selectedId) ?? agents[0] ?? null
  const activeValue = activeAgent === null ? "" : String(activeAgent.session.id)
  const canSubmit = !busy && activeAgent !== null && task.trim().length > 0

  function submit() {
    if (busy || activeAgent === null || task.trim().length === 0) return
    onDelegate(formatDelegationMessage(activeAgent.session, task))
    setTask("")
    setOpen(false)
  }

  return (
    <>
      <Button
        aria-label="Delegate to agent"
        disabled={busy}
        size="icon-sm"
        title="Delegate task to an agent"
        type="button"
        variant="ghost"
        onClick={() => {
          setOpen(true)
        }}
      >
        <SendIcon animateOnHover size={14} />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md p-5">
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-2">
              <TerminalIcon className="text-primary" size={16} />
              <DialogTitle className="text-base">Delegate to agent</DialogTitle>
            </div>
            {agents.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No running top-level agents on this place yet. Start an agent session first.
              </p>
            ) : (
              <>
                <label className="flex flex-col gap-1.5">
                  <span className="text-[12px] text-muted-foreground">Agent</span>
                  <Select
                    value={activeValue}
                    onValueChange={(value) => {
                      if (value !== null) setSelectedId(value)
                    }}
                  >
                    <SelectTrigger aria-label="Target agent">
                      <SelectValue>
                        {activeAgent === null
                          ? "Choose an agent"
                          : `${activeAgent.session.name || "Agent"} (#${String(activeAgent.session.id)})`}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {agents.map((entry) => (
                        <SelectItem key={entry.key} value={String(entry.session.id)}>
                          <span className="truncate">{entry.session.name || "Agent"}</span>
                          <Badge className="ml-auto font-mono text-[10px]" variant="secondary">
                            #{entry.session.id}
                          </Badge>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-[12px] text-muted-foreground">Task</span>
                  <HaloTextarea
                    autoFocus
                    placeholder="Describe the task to delegate..."
                    rows={3}
                    value={task}
                    onChange={(event) => {
                      setTask(event.target.value)
                    }}
                    onKeyDown={(event) => {
                      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                        event.preventDefault()
                        submit()
                      }
                    }}
                  />
                </label>
                <p className="text-[12px] text-muted-foreground">
                  The bot stays free immediately. The agent reports back only on critical events (failure, opened PR, or blocker).
                </p>
              </>
            )}
            <div className="flex justify-end gap-2">
              <DialogClose className="rounded-full px-4 text-muted-foreground transition-colors hover:text-foreground">Cancel</DialogClose>
              <HaloButton disabled={!canSubmit} type="button" onClick={submit}>
                Delegate
              </HaloButton>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
