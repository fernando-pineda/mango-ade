import { useState } from "react"
import { Button, ChatMarker, Stack, Text } from "rift-ds"

import { ProgramIcon } from "@/sidebar/programs"

import type { BotUIMessage } from "./chunks"

const LONG_EVENT_TEXT = 120

function eventText(message: BotUIMessage): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
}

export function ChatEventNotice({ message }: { message: BotUIMessage; tone?: "default" | "mobile" }) {
  const [expanded, setExpanded] = useState(false)
  const agent = message.metadata?.agent
  const kind = message.metadata?.kind ?? (agent === undefined ? "compaction" : "agent-report")
  const text = eventText(message)
  const label =
    agent === undefined
      ? "Chat auto-compacted"
      : `${agent.name.trim() === "" ? `Agent #${String(agent.session)}` : agent.name} sent a message`

  return (
    <Stack
      align="center"
      data-agent-session={agent === undefined ? undefined : String(agent.session)}
      data-event-kind={kind}
      data-slot="chat-event"
      gap="050"
      role="status"
    >
      <ChatMarker
        icon={
          agent === undefined ? (
            "compress"
          ) : (
            <span data-program={agent.program ?? ""}>
              <ProgramIcon program={agent.program} size={13} />
            </span>
          )
        }
      >
        {label}
      </ChatMarker>
      {text === "" ? null : (
        <Text align="center" lines={expanded ? undefined : 1} tier="caption" title={text} tone="neutral">
          {text}
        </Text>
      )}
      {text.length > LONG_EVENT_TEXT ? (
        <Button
          aria-expanded={expanded}
          label={expanded ? "Show less" : "Show more"}
          size="compact"
          variant="tertiary"
          onClick={() => {
            setExpanded((current) => !current)
          }}
        />
      ) : null}
    </Stack>
  )
}
