import { RiArrowRightUpLine, RiErrorWarningLine } from "@remixicon/react"
import { Component, useMemo, useState, type ReactNode } from "react"

import { Chip, type ChipColor } from "@/components/base/badges/chip"
import { Button } from "@/components/base/buttons/button"
import { ProgressBar } from "@/components/base/progress/progress"
import { openUrl } from "@/lib/ipc"
import { cx } from "@/utils/cx"

import { DataTable } from "../generative-ui-table"
import {
  alias,
  amount,
  bind,
  buttonMessage,
  children,
  CUSTOM_FORMAT,
  display,
  interpolate,
  isNode,
  list,
  MAX_EACH_ITEMS,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
  parseData,
  parseTemplate,
  RENDER_BUDGET,
  safeUrl,
  visible,
  type Scope,
  type TemplateNode,
} from "./template"

type Context = { budget: { left: number }; name: string; onSend: ((message: string) => Promise<void>) | null; sent: boolean }

const CHIP_COLORS: Readonly<Record<string, ChipColor>> = {
  default: "neutral",
  muted: "gray",
  accent: "orange",
  info: "blue",
  success: "lime",
  warning: "yellow",
  danger: "rose",
}

const TEXT_TONES: Readonly<Record<string, string>> = {
  default: "text-text-primary",
  muted: "text-text-secondary",
  accent: "text-accent-600",
  info: "text-status-blue-text",
  success: "text-status-lime-text",
  warning: "text-status-yellow-text",
  danger: "text-text-destructive",
}

const TEXT_STYLES: Readonly<Record<string, string>> = {
  title: "text-headline-medium",
  heading: "text-body-medium",
  body: "text-body-2-regular",
  caption: "text-caption-1-regular",
  mono: "font-mono text-caption-1-regular",
}

const GAPS: Readonly<Record<string, string>> = { none: "gap-0", sm: "gap-1.5", md: "gap-3", lg: "gap-5" }

const ALIGNS: Readonly<Record<string, string>> = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
  stretch: "items-stretch",
  between: "items-center justify-between",
}

function pick<T>(table: Readonly<Record<string, T>>, value: unknown, fallback: T): T {
  return typeof value === "string" && Object.hasOwn(table, value) ? (table[value] ?? fallback) : fallback
}

function take(context: Context, wanted: number): number {
  const allowed = Math.max(0, Math.min(wanted, context.budget.left))
  context.budget.left -= allowed
  return allowed
}

function tone(node: TemplateNode, scope: Scope): string {
  return display(bind(node.tone, scope)) || "default"
}

function Text({ className, children: text }: { className: string; children: string }) {
  return <span className={cx("min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]", className)}>{text}</span>
}

function Unsupported({ type }: { type: string }) {
  return (
    <span className="inline-flex items-center gap-1 text-caption-1-regular text-text-tertiary" data-ui-unsupported={type}>
      <RiErrorWarningLine aria-hidden className="size-3.5" />
      {type === "error" || type === "template" ? "This card could not be drawn" : "Update Mango to see this part"}
    </span>
  )
}

function ActionButton({ node, scope, context }: { node: TemplateNode; scope: Scope; context: Context }) {
  const [state, setState] = useState<"idle" | "confirming" | "sending" | "sent">(context.sent ? "sent" : "idle")
  const [error, setError] = useState<string | null>(null)
  const label = interpolate(node.label, scope) || "Send"
  const text = interpolate(node.send, scope).trim()
  const message = buttonMessage(label, context.name, text)
  const onSend = context.onSend
  const variant = node.style === "primary" ? "primary" : "secondary"
  if (state === "confirming" && onSend !== null) {
    return (
      <div className="flex w-full min-w-0 flex-col gap-2 rounded-xl border border-separator-border bg-background-secondary-default p-3" data-ui-confirm="">
        <p className="text-caption-1-regular text-text-secondary">Send to the agent</p>
        <p className="text-body-2-regular whitespace-pre-wrap text-text-primary [overflow-wrap:anywhere]">{message}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="small" variant="secondary" onClick={() => { setState("idle") }}>
            Cancel
          </Button>
          <Button
            size="small"
            onClick={() => {
              setState("sending")
              onSend(message).then(
                () => { setState("sent") },
                (failure: unknown) => {
                  setError(String(failure))
                  setState("idle")
                },
              )
            }}
          >
            Send
          </Button>
        </div>
      </div>
    )
  }
  return (
    <span className="inline-flex min-w-0 flex-col gap-1">
      <Button
        data-ui-button=""
        disabled={onSend === null || text === "" || state !== "idle" || context.sent}
        size="small"
        title={message}
        variant={variant}
        onClick={() => { setState("confirming") }}
      >
        {label}
      </Button>
      {error === null ? null : (
        <span className="text-caption-1-regular text-text-destructive" role="alert">
          Could not send: {error}
        </span>
      )}
    </span>
  )
}

function renderList(nodes: readonly unknown[], scope: Scope, context: Context, prefix: string): ReactNode[] {
  return nodes.map((node, index) => renderNode(node, scope, context, `${prefix}.${String(index)}`))
}

function renderNode(raw: unknown, scope: Scope, context: Context, key: string): ReactNode {
  if (!isNode(raw)) return null
  if (context.budget.left <= 0) return null
  context.budget.left -= 1
  const node = raw
  if (!visible(node, scope)) return null
  switch (node.type) {
    case "stack": {
      const horizontal = node.direction === "horizontal"
      return (
        <div
          key={key}
          className={cx(
            "flex min-w-0",
            horizontal ? "flex-row" : "flex-col",
            pick(GAPS, node.gap, horizontal ? "gap-3" : "gap-2"),
            pick(ALIGNS, node.align, horizontal ? "items-center" : "items-stretch"),
            node.wrap === true && "flex-wrap",
          )}
        >
          {renderList(children(node), scope, context, key)}
        </div>
      )
    }
    case "card": {
      const title = interpolate(node.title, scope)
      const subtitle = interpolate(node.subtitle, scope)
      return (
        <section key={key} className="flex min-w-0 flex-col gap-3 rounded-2xl border border-separator-border bg-background-primary-default p-4 shadow-card">
          {title === "" && subtitle === "" ? null : (
            <header className="flex min-w-0 flex-col gap-0.5">
              {title === "" ? null : <Text className="text-body-medium text-text-primary">{title}</Text>}
              {subtitle === "" ? null : <Text className="text-caption-1-regular text-text-secondary">{subtitle}</Text>}
            </header>
          )}
          {renderList(children(node), scope, context, key)}
        </section>
      )
    }
    case "text":
      return (
        <Text key={key} className={cx("block", pick(TEXT_STYLES, node.style, TEXT_STYLES.body ?? ""), pick(TEXT_TONES, tone(node, scope), "text-text-primary"))}>
          {interpolate(node.text, scope)}
        </Text>
      )
    case "badge":
      return (
        <Chip key={key} className="w-fit max-w-full" color={pick(CHIP_COLORS, tone(node, scope), "neutral")} variant="caption">
          <span className="truncate">{interpolate(node.text, scope)}</span>
        </Chip>
      )
    case "metric": {
      const delta = interpolate(node.delta, scope)
      return (
        <div key={key} className="flex min-w-0 flex-1 flex-col gap-1 rounded-xl bg-background-secondary-default px-3 py-2.5" data-ui-metric="">
          <Text className="text-caption-1-regular text-text-secondary">{interpolate(node.label, scope)}</Text>
          <span className="flex min-w-0 flex-wrap items-baseline gap-2">
            <Text className={cx("text-headline-medium", pick(TEXT_TONES, tone(node, scope), "text-text-primary"))}>{interpolate(node.value, scope)}</Text>
            {delta === "" ? null : (
              <Chip color={pick(CHIP_COLORS, tone(node, scope), "neutral")} variant="caption">
                {delta}
              </Chip>
            )}
          </span>
        </div>
      )
    }
    case "progress": {
      const max = amount(node.max ?? 100, scope) ?? 100
      const value = amount(node.value, scope) ?? 0
      const label = interpolate(node.label, scope)
      return (
        <ProgressBar
          key={key}
          aria-label={label === "" ? "Progress" : label}
          className="min-w-0"
          label={label === "" ? undefined : label}
          maxValue={max > 0 ? max : 100}
          minValue={0}
          showValueLabel
          size="sm"
          value={Math.min(Math.max(value, 0), max > 0 ? max : 100)}
        />
      )
    }
    case "fields": {
      const items = Array.isArray(node.items) ? node.items : list(node.items, scope)
      return (
        <dl key={key} className="grid min-w-0 grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5">
          {items.slice(0, take(context, Math.min(items.length, MAX_EACH_ITEMS))).flatMap((item, index) => {
            const field = typeof item === "object" && item !== null ? (item as Record<string, unknown>) : {}
            return [
              <dt key={`${String(index)}-label`} className="text-caption-1-regular text-text-secondary [overflow-wrap:anywhere]">
                {Array.isArray(node.items) ? interpolate(field.label, scope) : display(field.label)}
              </dt>,
              <dd key={`${String(index)}-value`} className="text-body-2-regular text-text-primary [overflow-wrap:anywhere]">
                {Array.isArray(node.items) ? interpolate(field.value, scope) : display(field.value)}
              </dd>,
            ]
          })}
        </dl>
      )
    }
    case "table": {
      const columns = (Array.isArray(node.columns) ? node.columns : []).slice(0, MAX_TABLE_COLUMNS).map((column) => interpolate(column, scope))
      const source = Array.isArray(node.rows) ? node.rows : list(node.rows, scope)
      const literal = Array.isArray(node.rows)
      const width = Math.max(columns.length, 1)
      const shown = Math.floor(take(context, Math.min(source.length, MAX_TABLE_ROWS) * width) / width)
      const rows = source.slice(0, shown).map((row) =>
        Array.isArray(row) ? row.slice(0, columns.length).map((cell) => (literal ? interpolate(cell, scope) : display(cell))) : [],
      )
      return <DataTable key={key} columns={columns} rows={rows} />
    }
    case "image": {
      const url = safeUrl(node.src, scope)
      const alt = interpolate(node.alt, scope)
      return url === null ? (
        <Text key={key} className="text-caption-1-regular text-text-tertiary">{alt}</Text>
      ) : (
        <img
          key={key}
          alt={alt}
          className="block max-h-64 w-full rounded-xl bg-background-tertiary-default object-contain"
          decoding="async"
          loading="lazy"
          referrerPolicy="no-referrer"
          src={url.href}
        />
      )
    }
    case "divider":
      return <hr key={key} className="border-separator-border" />
    case "link": {
      const url = safeUrl(node.href, scope)
      const label = interpolate(node.label, scope) || url?.host || ""
      if (url === null) return <Text key={key} className="text-body-2-regular text-text-secondary">{label}</Text>
      return (
        <button
          key={key}
          className="inline-flex max-w-full min-w-0 items-center gap-1 self-start rounded-md text-body-2-medium text-accent-600 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-border-focus-ring"
          data-ui-link={url.host}
          title={url.href}
          type="button"
          onClick={() => {
            void openUrl(url.href)
          }}
        >
          <span className="truncate">{label}</span>
          <span className="shrink-0 text-caption-1-regular text-text-tertiary">{url.host}</span>
          <RiArrowRightUpLine aria-hidden className="size-3.5 shrink-0" />
        </button>
      )
    }
    case "button":
      return <ActionButton key={key} context={context} node={node} scope={scope} />
    case "each": {
      const name = alias(node)
      return list(node.items, scope)
        .slice(0, MAX_EACH_ITEMS)
        .map((item, index) => renderList(children(node), { ...scope, [name]: item, $index: index + 1 }, context, `${key}.${String(index)}`))
    }
    default:
      return <Unsupported key={key} type={node.type} />
  }
}

type BoundaryProps = { template: string; data: string; children: ReactNode }

class CardBoundary extends Component<BoundaryProps, { failed: boolean; template: string; data: string }> {
  override state = { failed: false, template: this.props.template, data: this.props.data }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  static getDerivedStateFromProps(props: BoundaryProps, state: { template: string; data: string }) {
    return props.template === state.template && props.data === state.data ? null : { failed: false, template: props.template, data: props.data }
  }

  override render() {
    return this.state.failed ? <Unsupported type="error" /> : this.props.children
  }
}

type ViewProps = {
  slug: string
  name: string
  format: number
  template: string
  data: string
  onSend: ((message: string) => Promise<void>) | null
  sent?: boolean
}

function Tree({ name, format, template, data, onSend, sent = false }: Omit<ViewProps, "slug">) {
  const scope = useMemo(() => parseData(data), [data])
  const root = parseTemplate(template)
  if (format > CUSTOM_FORMAT) return <Unsupported type="format" />
  if (root === null) return <Unsupported type="template" />
  return renderNode(root, scope, { budget: { left: RENDER_BUDGET }, name, onSend, sent }, "root")
}

export function CustomUiView({ slug, ...props }: ViewProps) {
  return (
    <div className="flex max-w-full min-w-0 flex-col gap-2" data-ui="custom" data-ui-component={slug}>
      <CardBoundary data={props.data} template={props.template}>
        <Tree {...props} />
      </CardBoundary>
    </div>
  )
}
