export type BotSlashCommand = {
  id: string
  name: string
  description: string
  insert: string
}

export function botSlashCommands(): BotSlashCommand[] {
  return [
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
}