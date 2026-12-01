import type { PromptInputCommand } from "@/components/ai-elements/prompt-input"

export function botSlashCommands(onClear?: () => void): PromptInputCommand[] {
  const commands: PromptInputCommand[] = [
    {
      id: "agents",
      name: "agents",
      description: "Check on active agents and report status",
      insert: "Check on my active agents and report their current status.",
    },
    {
      id: "status",
      name: "status",
      description: "Summarize current workspace activity",
      insert: "Summarize the current workspace status and pending tasks.",
    },
    {
      id: "summarize",
      name: "summarize",
      description: "Summarize this conversation",
      insert: "Summarize our conversation so far.",
    },
    {
      id: "help",
      name: "help",
      description: "Show available bot capabilities",
      insert: "What tools and actions can you help me with?",
    },
  ]
  if (onClear !== undefined) {
    commands.push({
      id: "clear",
      name: "clear",
      description: "Clear conversation history",
      onSelect: onClear,
    })
  }
  return commands
}