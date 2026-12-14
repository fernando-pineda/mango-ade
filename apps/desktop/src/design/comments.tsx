import { RiCheckLine, RiCloseLine, RiDeleteBinLine, RiArrowGoBackLine, RiSendPlaneLine } from "@remixicon/react"
import { useEffect, useRef, useState } from "react"

import type { ListedBot } from "@/bots/ipc"

import { AgentChip, agentOf, useAgents, useAuthor } from "./agent"
import { resendComment, submitComment } from "./deliver"
import * as ipc from "./ipc"
import { applyComment, cancelDraft, designStore, frameTitle, openThread, reportError, revealNode, toggleDrawer, toggleResolved, useTheme } from "./store"
import type { DesignComment, JourneyNode, Theme } from "./types"

const ABOVE_PCT = 55

function ago(ms: number): string {
  const minutes = Math.round((Date.now() - ms) / 60000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${String(minutes)}m`
  const hours = Math.round(minutes / 60)
  return hours < 24 ? `${String(hours)}h` : `${String(Math.round(hours / 24))}d`
}

function AgentField({ agents, chosen, onChoose }: { agents: readonly ListedBot[]; chosen: number | null; onChoose: (id: number) => void }) {
  const author = useAuthor()
  if (author !== undefined) return <AgentChip agent={author} />
  if (agents.length === 0) return <span className="ujr-agent">No agents on this machine</span>
  return (
    <label className="ujr-agent">
      To
      <select
        aria-label="Send to agent"
        data-agent-picker=""
        value={chosen ?? ""}
        onChange={(event) => {
          onChoose(Number(event.target.value))
        }}
      >
        <option disabled value="">
          Pick an agent
        </option>
        {agents.map((item) => (
          <option key={item.bot.id} value={item.bot.id}>
            {item.bot.spec.name}
          </option>
        ))}
      </select>
    </label>
  )
}

export function Composer({ targets, pin, theme, label }: { targets: readonly string[]; pin: { nodeId: string; xPct: number; yPct: number } | null; theme: Theme; label: string }) {
  const agents = useAgents()
  const author = useAuthor()
  const busy = designStore.use((state) => state.busy)
  const [body, setBody] = useState("")
  const [chosen, setChosen] = useState<number | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    area.current?.focus({ preventScroll: true })
  }, [])
  const bot = author?.bot.id ?? chosen
  const send = () => {
    if (body.trim() === "" || busy) return
    void submitComment({ targetNodeIds: [...targets], pin: pin === null ? null : { ...pin, theme }, body: body.trim() }, theme, bot, (author ?? agentOf(agents, chosen))?.bot.spec.name ?? null)
  }
  return (
    <form
      className="ujr-card"
      data-composer=""
      data-ujr-ui=""
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
    >
      <header>
        <span>{label}</span>
        <button aria-label="Cancel comment" className="ujr-control is-icon" style={{ width: 24, minWidth: 24, height: 24 }} type="button" onClick={cancelDraft}>
          <RiCloseLine aria-hidden size={14} />
        </button>
      </header>
      <textarea
        ref={area}
        aria-label="Comment"
        placeholder="What should the agent change?"
        rows={3}
        value={body}
        onChange={(event) => {
          setBody(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey || !event.shiftKey)) {
            event.preventDefault()
            send()
          }
          if (event.key === "Escape") cancelDraft()
          event.stopPropagation()
        }}
      />
      <footer>
        <AgentField agents={agents} chosen={chosen} onChoose={setChosen} />
        <button className="ujr-control ujr-send" data-send-comment="" disabled={body.trim() === "" || busy} type="submit">
          {bot === null ? "Save" : "Send"}
        </button>
      </footer>
    </form>
  )
}

function Who({ comment, author }: { comment: { author: string; authorBotId: number | null; createdAtMs: number }; author: ListedBot | undefined }) {
  return (
    <span className="ujr-who">
      {comment.author === "agent" && author !== undefined ? <AgentChip agent={author} size={16} /> : <span>You</span>}
      <small>{ago(comment.createdAtMs)}</small>
    </span>
  )
}

export function Thread({ comment }: { comment: DesignComment }) {
  const place = designStore.use((state) => state.place)
  const journey = designStore.use((state) => state.journey)
  const agents = useAgents()
  const author = useAuthor()
  const theme = useTheme()
  const busy = designStore.use((state) => state.busy)
  const [reply, setReply] = useState("")
  if (place === null || journey === null) return null
  const run = (action: Promise<DesignComment | null>) => {
    void action.then((next) => {
      if (next !== null) applyComment(next)
    }, reportError)
  }
  const resolved = comment.status === "resolved"
  return (
    <div className="ujr-card" data-thread={comment.id} data-ujr-ui="">
      <header>
        <span>
          #{comment.number} · {comment.targetNodeIds.length > 1 ? `${String(comment.targetNodeIds.length)} frames` : frameTitle(journey, comment.targetNodeIds[0] ?? "")}
          {comment.deliveredAtMs !== null ? " · sent" : ""}
        </span>
        <span style={{ display: "flex", gap: 2 }}>
          {comment.deliveredAtMs === null && comment.author === "owner" && author !== undefined ? (
            <button
              aria-label={`Send to ${author.bot.spec.name}`}
              className="ujr-control is-icon"
              data-resend=""
              disabled={busy}
              style={{ width: 26, minWidth: 26, height: 26 }}
              title={`Send to ${author.bot.spec.name}`}
              type="button"
              onClick={() => {
                void resendComment(comment, theme, author.bot.id, author.bot.spec.name)
              }}
            >
              <RiSendPlaneLine aria-hidden size={14} />
            </button>
          ) : null}
          <button
            aria-label={resolved ? "Reopen comment" : "Resolve comment"}
            className="ujr-control is-icon"
            data-resolve=""
            style={{ width: 26, minWidth: 26, height: 26 }}
            title={resolved ? "Reopen" : "Resolve"}
            type="button"
            onClick={() => {
              run(ipc.resolveComment(place, journey.id, comment.id, !resolved))
            }}
          >
            {resolved ? <RiArrowGoBackLine aria-hidden size={14} /> : <RiCheckLine aria-hidden size={14} />}
          </button>
          <button
            aria-label="Delete comment"
            className="ujr-control is-icon"
            style={{ width: 26, minWidth: 26, height: 26 }}
            title="Delete"
            type="button"
            onClick={() => {
              run(
                ipc.deleteComment(place, journey.id, comment.id).then(() => {
                  openThread(null)
                  return null
                }),
              )
            }}
          >
            <RiDeleteBinLine aria-hidden size={14} />
          </button>
          <button aria-label="Close thread" className="ujr-control is-icon" style={{ width: 26, minWidth: 26, height: 26 }} type="button" onClick={() => {
            openThread(null)
          }}>
            <RiCloseLine aria-hidden size={14} />
          </button>
        </span>
      </header>
      <div className="ujr-thread">
        <div className="ujr-message">
          <Who author={agentOf(agents, comment.authorBotId)} comment={comment} />
          <p>{comment.body}</p>
        </div>
        {comment.replies.map((item) => (
          <div key={item.id} className="ujr-message">
            <Who author={agentOf(agents, item.authorBotId)} comment={item} />
            <p>{item.body}</p>
          </div>
        ))}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (reply.trim() === "") return
          run(ipc.replyComment(place, journey.id, comment.id, reply.trim()))
          setReply("")
        }}
      >
        <textarea
          aria-label="Reply"
          placeholder="Reply"
          rows={1}
          style={{ minHeight: 40 }}
          value={reply}
          onChange={(event) => {
            setReply(event.target.value)
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault()
              event.currentTarget.form?.requestSubmit()
            }
            event.stopPropagation()
          }}
        />
      </form>
    </div>
  )
}

export function FramePins({ node, comments, draft, thread, showResolved }: { node: JourneyNode; comments: readonly DesignComment[]; draft: { xPct: number; yPct: number } | null; thread: number | null; showResolved: boolean }) {
  const theme = useTheme()
  const visible = comments.filter((comment) => comment.targetNodeIds.includes(node.id) && (showResolved || comment.status === "open" || comment.id === thread))
  const pinned = visible.filter((comment) => comment.pin?.nodeId === node.id)
  const loose = visible.filter((comment) => comment.pin?.nodeId !== node.id)
  const active = visible.find((comment) => comment.id === thread)
  const anchor =
    active === undefined ? undefined : active.pin?.nodeId === node.id ? { x: active.pin.xPct, y: active.pin.yPct } : active.pin === null && active.targetNodeIds[0] === node.id ? { x: 0, y: 0 } : undefined
  const next = comments.reduce((max, comment) => Math.max(max, comment.number), 0) + 1
  return (
    <>
      {loose.length > 0 ? (
        <div className="ujr-frame-comments">
          {loose.map((comment) => (
            <PinButton key={comment.id} active={comment.id === thread} comment={comment} />
          ))}
        </div>
      ) : null}
      {pinned.map((comment) => (
        <span key={comment.id} className="ujr-pin" style={{ left: `${String(comment.pin?.xPct ?? 0)}%`, top: `${String(comment.pin?.yPct ?? 0)}%` }}>
          <PinButton active={comment.id === thread} comment={comment} />
        </span>
      ))}
      {draft !== null ? (
        <>
          <span className="ujr-pin" style={{ left: `${String(draft.xPct)}%`, top: `${String(draft.yPct)}%` }}>
            <span className="ujr-pin-button is-draft" data-draft-pin="">
              {next}
            </span>
          </span>
          <div className={`ujr-float${draft.yPct > ABOVE_PCT ? " is-above" : ""}`} style={{ left: `calc(${String(draft.xPct)}% + 20px)`, top: `${String(draft.yPct)}%` }}>
            <Composer label={node.title} pin={{ nodeId: node.id, xPct: draft.xPct, yPct: draft.yPct }} targets={[node.id]} theme={theme} />
          </div>
        </>
      ) : null}
      {active !== undefined && anchor !== undefined ? (
        <div className={`ujr-float${anchor.y > ABOVE_PCT ? " is-above" : ""}`} style={{ left: `calc(${String(anchor.x)}% + 20px)`, top: `${String(anchor.y)}%` }}>
          <Thread comment={active} />
        </div>
      ) : null}
    </>
  )
}

function PinButton({ comment, active }: { comment: DesignComment; active: boolean }) {
  return (
    <button
      aria-label={`Comment ${String(comment.number)}`}
      className={`ujr-pin-button${active ? " is-active" : ""}${comment.status === "resolved" ? " is-resolved" : ""}`}
      data-pin={comment.number}
      data-ujr-ui=""
      type="button"
      onClick={() => {
        openThread(active ? null : comment.id)
      }}
    >
      {comment.number}
    </button>
  )
}

export function CommentsDrawer({ onFocus }: { onFocus: (node: string) => void }) {
  const journey = designStore.use((state) => state.journey)
  const comments = designStore.use((state) => state.comments)
  const showResolved = designStore.use((state) => state.showResolved)
  const thread = designStore.use((state) => state.thread)
  if (journey === null) return null
  const shown = comments.filter((comment) => showResolved || comment.status === "open").toReversed()
  return (
    <aside aria-label="Review comments" className="ujr-chrome ujr-drawer" data-comments-drawer="" data-ujr-ui="">
      <header>
        <span>Comments</span>
        <span style={{ display: "flex", gap: 4 }}>
          <button aria-pressed={showResolved} className="ujr-control" type="button" onClick={toggleResolved}>
            {showResolved ? "Hide resolved" : "Show resolved"}
          </button>
          <button aria-label="Close comments" className="ujr-control is-icon" type="button" onClick={() => {
            toggleDrawer(false)
          }}>
            <RiCloseLine aria-hidden size={16} />
          </button>
        </span>
      </header>
      {shown.length === 0 ? (
        <p className="ujr-empty">{comments.length === 0 ? "No comments yet. Press C and click a frame to leave one." : "No open comments."}</p>
      ) : (
        <ol>
          {shown.map((comment) => (
            <li key={comment.id}>
              <button
                aria-current={comment.id === thread}
                className="ujr-entry"
                data-comment-entry={comment.id}
                type="button"
                onClick={() => {
                  const target = comment.pin?.nodeId ?? comment.targetNodeIds[0]
                  if (target !== undefined) {
                    revealNode(target)
                    onFocus(target)
                  }
                  openThread(comment.id)
                }}
              >
                <small>
                  #{comment.number} · {comment.targetNodeIds.map((id) => frameTitle(journey, id)).join(", ")} · {comment.status === "resolved" ? "resolved" : comment.deliveredAtMs !== null ? "sent" : "open"} · {ago(comment.createdAtMs)}
                </small>
                <p>{comment.body}</p>
              </button>
            </li>
          ))}
        </ol>
      )}
    </aside>
  )
}
