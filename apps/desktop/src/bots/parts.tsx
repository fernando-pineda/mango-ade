import type { DynamicToolUIPart, UIMessage } from "ai"
import { Streamdown } from "streamdown"
import * as v from "valibot"

import { CopyIcon } from "@/components/animate-ui/icons/copy"
import { Artifact, ArtifactAction, ArtifactActions, ArtifactContent, ArtifactHeader, ArtifactTitle } from "@/components/ai-elements/artifact"
import { MessageResponse } from "@/components/ai-elements/message"
import { Reasoning } from "@/components/ai-elements/reasoning"
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput, type ToolState } from "@/components/ai-elements/tool"

import { actionSchema, outcomeSchema, type BotAction } from "./ipc"

type Part = UIMessage["parts"][number]

function asAction(part: DynamicToolUIPart): BotAction | null {
  const input = typeof part.input === "object" && part.input !== null ? part.input : {}
  const parsed = v.safeParse(actionSchema, { ...input, name: part.toolName })
  return parsed.success ? parsed.output : null
}

function asOutcome(part: DynamicToolUIPart) {
  if (part.state !== "output-available") return null
  const parsed = v.safeParse(outcomeSchema, part.output)
  return parsed.success ? parsed.output : null
}

function toolTitle(action: BotAction): string {
  switch (action.name) {
    case "agents":
      return "List agents"
    case "prompt_agent":
      return `Prompt agent ${String(action.agent)}`
    case "read_agent":
      return `Read agent ${String(action.agent)}`
    case "wait_agent":
      return `Wait for agent ${String(action.agent)}`
    case "show_artifact":
      return action.title
    case "remember":
      return "Remember"
    case "forget":
      return `Forget fact ${String(action.number)}`
    case "browser_open":
      return `Open ${action.url}`
    case "screenshot":
      return "Screenshot"
    case "computer":
      return action.summary
  }
}

function toolState(part: DynamicToolUIPart): ToolState {
  if (part.state === "output-available") return "done"
  if (part.state === "output-error" || part.state === "output-denied") return "failed"
  return "running"
}

function screenshotSource(data: string): string {
  return `data:image/png;base64,${data}`
}

function ArtifactView({ action }: { action: Extract<BotAction, { name: "show_artifact" }> }) {
  return (
    <Artifact>
      <ArtifactHeader>
        <ArtifactTitle>{action.title}</ArtifactTitle>
        <ArtifactActions>
          <ArtifactAction
            label="Copy"
            onClick={() => {
              void navigator.clipboard.writeText(action.content)
            }}
          >
            <CopyIcon animateOnHover size={14} />
          </ArtifactAction>
        </ArtifactActions>
      </ArtifactHeader>
      <ArtifactContent className="max-h-[480px] text-sm">
        {action.kind === "html" ? (
          <iframe className="h-[400px] w-full rounded bg-white" sandbox="" srcDoc={action.content} title={action.title} />
        ) : (
          <Streamdown>{action.kind === "code" ? `\`\`\`${action.language ?? ""}\n${action.content}\n\`\`\`` : action.content}</Streamdown>
        )}
      </ArtifactContent>
    </Artifact>
  )
}

function ToolView({ part }: { part: DynamicToolUIPart }) {
  const action = asAction(part)
  const outcome = asOutcome(part)
  if (action?.name === "show_artifact" && outcome !== null) return <ArtifactView action={action} />
  return (
    <div className="flex flex-col gap-2">
      <Tool>
        <ToolHeader state={toolState(part)} title={action === null ? `Unknown tool ${part.toolName}` : toolTitle(action)} />
        <ToolContent>
          <ToolInput input={part.input} />
          {part.state === "output-error" || outcome !== null ? (
            <ToolOutput
              errorText={part.state === "output-error" ? part.errorText : undefined}
              output={outcome?.type === "text" ? <pre className="p-3 font-mono whitespace-pre-wrap">{outcome.text}</pre> : "Screenshot below."}
            />
          ) : null}
        </ToolContent>
      </Tool>
      {outcome?.type === "image" ? <img alt="What the bot's screen showed" className="max-w-full rounded-md border" src={screenshotSource(outcome.data)} /> : null}
    </div>
  )
}

export function PartView({ part, role }: { part: Part; role: UIMessage["role"] }) {
  switch (part.type) {
    case "text":
      return role === "user" ? <p className="whitespace-pre-wrap">{part.text}</p> : <MessageResponse>{part.text}</MessageResponse>
    case "reasoning":
      return <Reasoning isStreaming={part.state === "streaming"} text={part.text} />
    case "dynamic-tool":
      return <ToolView part={part} />
    default:
      return null
  }
}
