import { Children, createContext, memo, useContext, type ComponentProps, type MouseEvent, type ReactNode } from "react"
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown"
import remarkBreaks from "remark-breaks"
import remarkGfm from "remark-gfm"

import { openUrl } from "@/lib/ipc"
import { report } from "@/lib/report"
import { cx } from "@/utils/cx"

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const DEFINITION = /^ {0,3}\[[^\]]+\]:\s*\S/m
const WRAP = "[overflow-wrap:anywhere]"

function opensFence(marker: string | null, info: string): marker is string {
  return marker !== null && !(marker.startsWith("`") && info.includes("`"))
}

export function splitMarkdownBlocks(text: string): string[] {
  if (DEFINITION.test(text)) return text.trim() === "" ? [] : [text]
  const blocks: string[] = []
  let current: string[] = []
  let fence: string | null = null
  let gap = 0
  const flush = () => {
    if (current.length > 0) blocks.push(current.join("\n"))
    current = []
  }
  for (const line of text.split("\n")) {
    const [, marker = null, info = ""] = FENCE.exec(line) ?? []
    if (fence === null) {
      if (line.trim() === "") {
        gap += 1
        continue
      }
      if (gap > 0 && !/^\s/.test(line)) flush()
      else if (gap > 0) current.push(...Array<string>(gap).fill(""))
      gap = 0
      current.push(line)
      if (opensFence(marker, info)) fence = marker
    } else {
      current.push(line)
      if (marker !== null && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = null
    }
  }
  flush()
  return blocks
}

function isExternalHttpUrl(href: string | undefined): href is string {
  if (href === undefined) return false
  try {
    const { protocol } = new URL(href)
    return protocol === "http:" || protocol === "https:"
  } catch {
    return false
  }
}

const AGENT_SCHEME = "agent:"
const GROUP_SCHEME = "group:"

export const MarkdownMentionContext = createContext<((target: string, label: string, kind?: "group") => ReactNode) | null>(null)

function urlTransform(url: string): string {
  return url.startsWith(AGENT_SCHEME) || url.startsWith(GROUP_SCHEME) ? url : defaultUrlTransform(url)
}

function MarkdownLink({ href, children }: ComponentProps<"a">) {
  const mention = useContext(MarkdownMentionContext)
  if (mention !== null && (href?.startsWith(AGENT_SCHEME) || href?.startsWith(GROUP_SCHEME))) {
    const label = Children.toArray(children)
      .filter((child) => typeof child === "string")
      .join("")
      .replace(/^@/, "")
    return href.startsWith(GROUP_SCHEME) ? mention(href.slice(GROUP_SCHEME.length), label, "group") : mention(href.slice(AGENT_SCHEME.length), label)
  }
  if (!isExternalHttpUrl(href)) return <span className={cx("font-medium text-text-primary", WRAP)}>{children}</span>
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault()
    openUrl(href).catch(report)
  }
  return (
    <a className={cx("font-medium text-text-primary underline underline-offset-2", WRAP)} href={href} rel="noreferrer" target="_blank" onClick={onClick}>
      {children}
    </a>
  )
}

const HEADING = cx("text-body-medium text-text-primary", WRAP)

const COMPONENTS: Components = {
  a: MarkdownLink,
  p: ({ children }) => <p className={cx("text-body-regular text-text-primary", WRAP)}>{children}</p>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  h1: ({ children }) => <h3 className={HEADING}>{children}</h3>,
  h2: ({ children }) => <h3 className={HEADING}>{children}</h3>,
  h3: ({ children }) => <h3 className={HEADING}>{children}</h3>,
  h4: ({ children }) => <h4 className={HEADING}>{children}</h4>,
  h5: ({ children }) => <h5 className={HEADING}>{children}</h5>,
  h6: ({ children }) => <h6 className={HEADING}>{children}</h6>,
  ul: ({ children }) => <ul className="ms-5 flex list-disc flex-col gap-1 text-body-regular text-text-primary">{children}</ul>,
  ol: ({ children, start }) => (
    <ol className="ms-5 flex list-decimal flex-col gap-1 text-body-regular text-text-primary" start={start}>
      {children}
    </ol>
  ),
  li: ({ children }) => <li className={cx("min-w-0 ps-1", WRAP)}>{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="flex flex-col gap-2 border-s-2 border-separator-border ps-3 text-text-secondary">{children}</blockquote>
  ),
  hr: () => <hr className="border-separator-border" />,
  code: ({ children }) => (
    <code className={cx("rounded-md bg-background-tertiary-default px-1 py-0.5 font-mono text-[0.9em]", WRAP)}>{children}</code>
  ),
  pre: ({ children }) => (
    <pre className="max-w-full overflow-x-auto rounded-xl border border-separator-border bg-background-primary-default p-3 font-mono text-caption-1-regular text-text-primary [&_code]:rounded-none [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-[1em] [&_code]:[overflow-wrap:normal]">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="max-w-full overflow-x-auto rounded-xl border border-separator-border">
      <table className="w-full border-collapse text-body-2-regular text-text-primary">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border-b border-separator-border bg-background-secondary-default px-3 py-1.5 text-start text-body-2-medium">{children}</th>,
  td: ({ children }) => <td className={cx("border-b border-separator-border px-3 py-1.5", WRAP)}>{children}</td>,
  img: ({ alt }) => <span className="text-text-tertiary">{alt}</span>,
}

const REMARK_PLUGINS = [remarkGfm, remarkBreaks]

export const MarkdownBlock = memo(function MarkdownBlock({ markdown }: { markdown: string }) {
  return (
    <ReactMarkdown components={COMPONENTS} remarkPlugins={REMARK_PLUGINS} urlTransform={urlTransform}>
      {markdown}
    </ReactMarkdown>
  )
})
