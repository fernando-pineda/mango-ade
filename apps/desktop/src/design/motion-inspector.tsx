import { RiDeleteBinLine, RiPlayFill } from "@remixicon/react"
import { useEffect, useState } from "react"

import { sendChat } from "@/bots/chat-store"
import { botsStore } from "@/bots/store"
import { cx } from "@/utils/cx"

import { Choice, ICON_BUTTON, LABEL, Section, Slider, Toggle } from "./fields"
import { RiFilmLine, RiPauseLine, RiRefreshLine, RiRobot2Line, RiSparklingLine, RiStopLine } from "./icons"
import { compileMotion } from "./motion-ai"
import { canvasElement, pauseMotion, playbackStore, playMotions, playPage, resumeMotion, scrubMotion, stopMotion } from "./motion-runtime"
import { ANIMATED, motionBase, motionPatch, presetMotion, PRESET_LABELS } from "./motion-spec"
import { easingCurve } from "./spring"
import { commit, designStore } from "./store"
import { EASINGS, MOTION_TRIGGERS, type DesignNode, type MotionPreset, type MotionSpec, type MotionTrigger } from "./types"

const TRIGGER_LABELS: Record<MotionTrigger, string> = { mount: "On load", hover: "Hover", click: "Click", loop: "Loop" }
const EASING_LABELS: Record<MotionSpec["easing"], string> = { ease: "Ease", ease_in: "Ease in", ease_out: "Ease out", ease_in_out: "Ease in out", linear: "Linear", bouncy: "Bouncy", spring: "Spring", custom_bezier: "Custom bezier" }

type Origin = { kind: "compiler"; notes: string[] } | { kind: "agent"; text: string } | { kind: "error"; text: string }

function playNode(page: number, node: DesignNode, spec: MotionSpec) {
  requestAnimationFrame(() => {
    const element = canvasElement(page, node.id)
    if (element !== null) playMotions(node.id, [{ element, spec, base: motionBase(node) }])
  })
}

function CurvePreview({ spec }: { spec: MotionSpec }) {
  const points = easingCurve(spec, 48)
  const top = Math.max(1.05, ...points.map((point) => point.y))
  const bottom = Math.min(-0.05, ...points.map((point) => point.y))
  const height = top - bottom
  const d = points.map((point, at) => (at === 0 ? "M" : "L") + (point.x * 100).toFixed(2) + " " + (((top - point.y) / height) * 60).toFixed(2)).join(" ")
  const baseline = ((top - 1) / height) * 60
  return (
    <svg aria-label={"Easing curve " + EASING_LABELS[spec.easing]} className="h-16 w-full rounded-md bg-background-primary-default" data-easing-curve={spec.easing} preserveAspectRatio="none" role="img" viewBox="0 0 100 60">
      <line stroke="var(--color-separator-border)" strokeDasharray="2 2" strokeWidth={0.6} x1={0} x2={100} y1={baseline} y2={baseline} />
      <path d={d} fill="none" stroke="var(--color-accent-500)" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

function PlaybackBar({ page, node }: { page: number; node: DesignNode | null }) {
  const playback = playbackStore.use((state) => state)
  const mine = node !== null && playback.target === node.id
  const pageTarget = "page:" + String(page)
  const active = mine || playback.target === pageTarget
  return (
    <div className="flex flex-col gap-2 border-b border-separator-border px-3 py-3" data-motion-playback="">
      <div className="flex items-center gap-1">
        <button aria-label={active && playback.playing ? "Pause" : "Play"} className={cx(ICON_BUTTON, "size-8 bg-accent-500 text-white hover:bg-accent-500")} data-motion-play="" disabled={node?.motion == null && !active} type="button" onClick={() => {
          if (active && playback.playing) pauseMotion()
          else if (active && playback.progress < 1) resumeMotion()
          else if (node?.motion != null) playNode(page, node, node.motion)
        }}>
          {active && playback.playing ? <RiPauseLine aria-hidden size={16} /> : <RiPlayFill aria-hidden size={16} />}
        </button>
        <button aria-label="Replay" className={cx(ICON_BUTTON, "size-8")} data-motion-replay="" disabled={node?.motion == null} type="button" onClick={() => {
          if (node?.motion != null) playNode(page, node, node.motion)
        }}>
          <RiRefreshLine aria-hidden size={15} />
        </button>
        <button aria-label="Stop and restore" className={cx(ICON_BUTTON, "size-8")} data-motion-stop="" disabled={playback.target === null} type="button" onClick={stopMotion}>
          <RiStopLine aria-hidden size={15} />
        </button>
        <button className="ms-auto flex h-8 cursor-pointer items-center gap-1 rounded-lg bg-background-tertiary-default px-2 text-caption-1-medium text-text-primary" data-motion-play-page="" type="button" onClick={() => {
          playPage(page)
        }}>
          <RiFilmLine aria-hidden size={14} />
          Play page
        </button>
      </div>
      <label className="flex items-center gap-2">
        <span className="sr-only">Timeline</span>
        <input
          aria-label="Timeline"
          className="h-4 min-w-0 flex-1 cursor-pointer accent-accent-500"
          data-motion-scrubber=""
          disabled={!active && node?.motion == null}
          max={1000}
          min={0}
          type="range"
          value={Math.round((active ? playback.progress : 0) * 1000)}
          onChange={(event) => {
            if (!active && node?.motion != null) {
              const element = canvasElement(page, node.id)
              if (element !== null) playMotions(node.id, [{ element, spec: { ...node.motion, iterations: 1 }, base: motionBase(node) }])
            }
            scrubMotion(Number(event.target.value) / 1000)
          }}
          onKeyDown={(event) => {
            event.stopPropagation()
          }}
        />
        <span className="w-16 text-right text-caption-2-medium text-text-secondary tabular-nums" data-motion-time="">
          {Math.round((active ? playback.progress : 0) * (active ? playback.durationMs : (node?.motion?.durationMs ?? 0)))} ms
        </span>
      </label>
    </div>
  )
}

function CreateMotion({ page, node, onApply }: { page: number; node: DesignNode; onApply: (spec: MotionSpec) => boolean }) {
  const [prompt, setPrompt] = useState("")
  const [origin, setOrigin] = useState<Origin | null>(null)
  const [sending, setSending] = useState(false)
  const place = designStore.use((state) => state.place)
  const project = designStore.use((state) => state.project)
  const bot = botsStore.use((map) => (place === null ? undefined : map.get(place)?.bots[0]?.bot))
  const create = () => {
    if (prompt.trim() === "") return
    const compiled = compileMotion(prompt, node)
    setOrigin(onApply(compiled.spec) ? { kind: "compiler", notes: compiled.notes } : null)
  }
  const ask = async () => {
    if (place === null || project === null || bot === undefined || prompt.trim() === "") return
    setSending(true)
    const text = [
      "Design the motion for one layer in Mango Design and apply it with design_mutate_nodes.",
      "Project " + String(project.id) + " (" + project.name + "), page " + String(page) + ", node " + JSON.stringify(node.id) + " (" + node.kind + ", " + node.name + ").",
      "Current motion: " + JSON.stringify(node.motion ?? null),
      "Request: " + prompt.trim(),
      "Set the node's motion field (MotionSpec: preset, trigger, durationMs, delayMs, iterations, direction, easing, overshoot, opacity/scale/translateX/translateY/rotate/blur/svgDraw as [from, to]) in one update op.",
    ].join("\n")
    try {
      await sendChat(place, bot.id, { text, images: [], videos: [], files: [] })
      setOrigin({ kind: "agent", text: "Sent to " + bot.spec.name + ". The change appears here when it edits the layer." })
    } catch (error) {
      setOrigin({ kind: "error", text: error instanceof Error ? error.message : String(error) })
    } finally {
      setSending(false)
    }
  }
  return (
    <Section title="Create motion">
      <textarea
        aria-label="Describe the motion"
        className="min-h-16 w-full resize-y rounded-md bg-background-tertiary-default px-2 py-1.5 text-body-2-regular text-text-primary outline-none focus:ring-2 focus:ring-border-focus-ring"
        data-motion-prompt=""
        placeholder="Slide up and pop in with a bouncy spring, 800 ms"
        value={prompt}
        onChange={(event) => {
          setPrompt(event.target.value)
        }}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) create()
        }}
      />
      <div className="flex items-center gap-1.5">
        <button className="flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-accent-500 text-body-2-medium text-white disabled:opacity-50" data-create-motion="" disabled={prompt.trim() === ""} type="button" onClick={create}>
          <RiSparklingLine aria-hidden size={14} />
          Create motion
        </button>
        {bot !== undefined ? (
          <button aria-label={"Ask " + bot.spec.name} className="flex h-8 cursor-pointer items-center gap-1 rounded-lg bg-background-tertiary-default px-2 text-caption-1-medium text-text-primary disabled:opacity-50" data-ask-agent="" disabled={prompt.trim() === "" || sending} title={"Ask " + bot.spec.name + " to refine it"} type="button" onClick={() => {
            void ask()
          }}>
            <RiRobot2Line aria-hidden size={14} />
            {sending ? "Sending" : "Ask agent"}
          </button>
        ) : null}
      </div>
      {origin?.kind === "compiler" ? (
        <p className="text-caption-2-regular text-text-secondary" data-motion-origin="compiler">
          Built instantly by the on-device motion compiler: {origin.notes.join(", ")}.
        </p>
      ) : origin !== null ? (
        <p className={cx("text-caption-2-regular", origin.kind === "error" ? "text-text-destructive" : "text-text-secondary")} data-motion-origin={origin.kind} role={origin.kind === "error" ? "alert" : undefined}>
          {origin.text}
        </p>
      ) : null}
    </Section>
  )
}

function PropertyRow({ spec, field, onChange }: { spec: MotionSpec; field: (typeof ANIMATED)[number]; onChange: (pair: [number, number] | null) => void }) {
  const pair = spec[field.key]
  return (
    <div className="flex flex-col gap-1.5" data-motion-property={field.key}>
      <label className="flex items-center justify-between">
        <span className="text-caption-1-medium text-text-primary">{field.label}</span>
        <input aria-label={"Animate " + field.label} checked={pair != null} type="checkbox" onChange={(event) => {
          onChange(event.target.checked ? [field.key === "scale" ? 0.6 : field.key === "opacity" || field.key === "svgDraw" ? 0 : field.rest, field.rest] : null)
        }} />
      </label>
      {pair != null ? (
        <div className="grid grid-cols-2 gap-2">
          <Slider label={field.label + " from"} max={field.max} min={field.min} step={field.step} value={pair[0]} onCommit={(value) => {
            onChange([value, pair[1]])
          }} />
          <Slider label={field.label + " to"} max={field.max} min={field.min} step={field.step} value={pair[1]} onCommit={(value) => {
            onChange([pair[0], value])
          }} />
        </div>
      ) : null}
    </div>
  )
}

export default function MotionInspector({ node, page }: { node: DesignNode | null; page: number }) {
  useEffect(() => stopMotion, [])
  if (node === null) {
    return (
      <>
        <PlaybackBar node={null} page={page} />
        <p className="px-3 py-3 text-caption-1-regular text-text-tertiary">Select a layer to give it motion, or play every animated layer on this page.</p>
      </>
    )
  }
  const spec = node.motion
  const apply = (next: MotionSpec, key: string | null = null): boolean => {
    const done = commit(page, [{ op: "update", id: node.id, set: { motion: motionPatch({ ...next, svgDraw: node.kind === "vector" ? (next.svgDraw ?? null) : null }) } }], key)
    if (done) playNode(page, node, next)
    return done
  }
  const presets: MotionPreset[] = ["fade_in", "slide_up", "pop_bouncy", "float", "pulse", ...(node.kind === "vector" ? (["svg_draw"] as const) : []), ...(node.shader != null ? (["glass_shimmer"] as const) : [])]
  const fields = ANIMATED.filter((field) => field.key !== "svgDraw" || node.kind === "vector")
  return (
    <div data-motion-inspector={node.id}>
      <PlaybackBar node={node} page={page} />
      <CreateMotion node={node} page={page} onApply={(next) => apply(next)} />
      <Section title="Presets">
        <div className="flex flex-wrap gap-1.5">
          {presets.map((preset) => (
            <button key={preset} aria-pressed={spec?.preset === preset} className={cx("h-7 cursor-pointer rounded-md px-2 text-caption-1-medium", spec?.preset === preset ? "bg-accent-500 text-white" : "bg-background-tertiary-default text-text-secondary hover:text-text-primary")} data-motion-preset={preset} type="button" onClick={() => {
              apply(presetMotion(preset, node))
            }}>
              {PRESET_LABELS[preset]}
            </button>
          ))}
        </div>
      </Section>
      {spec == null ? null : (
        <>
          <Section action={
            <button aria-label="Remove motion" className={ICON_BUTTON} type="button" onClick={() => {
              stopMotion()
              commit(page, [{ op: "update", id: node.id, set: { motion: null } }])
            }}>
              <RiDeleteBinLine aria-hidden size={13} />
            </button>
          } title={spec.name === "" ? "Motion" : spec.name}>
            <div className="grid grid-cols-2 gap-2">
              <Choice label="Trigger" options={MOTION_TRIGGERS.map((trigger) => ({ value: trigger, label: TRIGGER_LABELS[trigger] }))} value={spec.trigger} onChange={(trigger) => {
                apply({ ...spec, trigger, iterations: trigger === "loop" ? 0 : spec.iterations === 0 ? 1 : spec.iterations })
              }} />
              <Choice label="Easing" options={EASINGS.map((easing) => ({ value: easing, label: EASING_LABELS[easing] }))} value={spec.easing} onChange={(easing) => {
                apply({ ...spec, easing, overshoot: easing === "bouncy" || easing === "spring" ? Math.max(spec.overshoot, 40) : spec.overshoot, cubicBezier: easing === "custom_bezier" ? (spec.cubicBezier ?? [0.2, 0.8, 0.2, 1]) : spec.cubicBezier })
              }} />
            </div>
            <div className="flex gap-1.5">
              <Toggle label="Loop" pressed={spec.iterations === 0} onChange={(loop) => {
                apply({ ...spec, iterations: loop ? 0 : 1 })
              }} />
              <Toggle label="Alternate" pressed={spec.direction === "alternate"} onChange={(alternate) => {
                apply({ ...spec, direction: alternate ? "alternate" : "normal" })
              }} />
            </div>
            <Slider label="Duration (ms)" max={10000} min={50} step={10} value={spec.durationMs} onCommit={(durationMs) => {
              apply({ ...spec, durationMs }, "motion-duration")
            }} />
            <Slider label="Delay (ms)" max={5000} min={0} step={10} value={spec.delayMs} onCommit={(delayMs) => {
              apply({ ...spec, delayMs }, "motion-delay")
            }} />
            <Slider disabled={spec.easing !== "bouncy" && spec.easing !== "spring"} label="Bouncy overshoot" max={100} min={0} value={spec.overshoot} onCommit={(overshoot) => {
              apply({ ...spec, overshoot }, "motion-overshoot")
            }} />
            <span className={LABEL}>Easing curve</span>
            <CurvePreview spec={spec} />
          </Section>
          <Section title="Animated properties">
            {fields.map((field) => (
              <PropertyRow key={field.key} field={field} spec={spec} onChange={(pair) => {
                apply({ ...spec, [field.key]: pair }, "motion-" + field.key)
              }} />
            ))}
          </Section>
        </>
      )}
    </div>
  )
}
