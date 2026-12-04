import { Children, isValidElement, type ComponentProps, type MouseEvent, type ReactElement, type ReactNode } from "react"
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown"
import remarkGfm from "remark-gfm"
import { CodeBlock, Prose } from "rift-ds"
import { MarkdownCode, markdownComponents } from "rift-ds/markdown"

import { useHighlightedCode } from "@/hooks/use-highlighted-code"
import { openUrl } from "@/lib/ipc"
import { report } from "@/lib/report"

function isExternalHttpUrl(href: string | undefined): href is string {
  if (!href) return false
  try {
    const { protocol } = new URL(href)
    return protocol === "http:" || protocol === "https:"
  } catch {
    return false
  }
}

function MarkdownLink({ children, href, ...props }: ComponentProps<"a"> & ExtraProps) {
  const domProps = { ...props }
  delete domProps.node
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (isExternalHttpUrl(href)) {
      event.preventDefault()
      void openUrl(href).catch(report)
    }
  }

  return (
    <a {...domProps} href={href} rel="noreferrer" target="_blank" onClick={handleClick}>
      {children}
    </a>
  )
}

function fenceOf(children: ReactNode): { code: string; language: string } | null {
  const element = Children.toArray(children).find(
    (child): child is ReactElement<ComponentProps<"code">> => isValidElement(child) && child.type === "code",
  )
  const text = element?.props.children
  if (typeof text !== "string") return null
  return {
    code: text.replace(/\n$/, ""),
    language: /language-(\S+)/.exec(element?.props.className ?? "")?.[1] ?? "",
  }
}

function MarkdownPre({ children, ...props }: ComponentProps<"pre"> & ExtraProps) {
  const fence = fenceOf(children)
  const lines = useHighlightedCode(fence?.code ?? "", fence?.language ?? "")
  if (fence === null || (fence.language !== "" && lines === undefined)) return <MarkdownCode {...props}>{children}</MarkdownCode>
  return <CodeBlock code={fence.code} language={fence.language === "" ? undefined : fence.language} lines={lines} />
}

const COMPONENTS: Components = { ...markdownComponents, a: MarkdownLink, pre: MarkdownPre }

export function Markdown({ children, size }: { children: string; size?: ComponentProps<typeof Prose>["size"] }) {
  return (
    <Prose data-slot="markdown" size={size}>
      <ReactMarkdown components={COMPONENTS} remarkPlugins={[remarkGfm]}>
        {children}
      </ReactMarkdown>
    </Prose>
  )
}
