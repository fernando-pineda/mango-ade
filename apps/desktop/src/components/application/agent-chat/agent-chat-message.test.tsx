import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/ipc", () => ({ openUrl: vi.fn() }))

import { StreamedText } from "./agent-chat-message"
import { splitMarkdownBlocks } from "./markdown-block"

const render = (text: string) => renderToStaticMarkup(<StreamedText text={text} />)

describe("StreamedText markdown", () => {
  it("renders inline code, bold and links instead of raw markdown", () => {
    const html = render("Deploy to `prod` and hit `/health`. **Done** see [docs](https://example.com/a).")
    expect(html).toContain("<code")
    expect(html).toContain(">prod</code>")
    expect(html).toContain(">/health</code>")
    expect(html).toContain("<strong")
    expect(html).toContain('href="https://example.com/a"')
    expect(html).not.toContain("`prod`")
    expect(html).not.toContain("**Done**")
  })

  it("renders lists and fenced code blocks with their own horizontal scroll box", () => {
    const html = render("Steps:\n\n- one\n- two\n\n```sh\ncurl https://example.com/a/very/long/path --header 'x: y'\n```")
    expect(html).toContain("<ul")
    expect(html.match(/<li/g)).toHaveLength(2)
    expect(html).toMatch(/<pre class="[^"]*overflow-x-auto[^"]*"><code/)
    expect(html).not.toContain("```")
  })

  it("keeps a single newline as a line break like the previous plain renderer", () => {
    expect(render("first line\nsecond line")).toContain("first line<br/>\nsecond line")
  })

  it("wraps long identifiers and wide tables inside their own box", () => {
    const html = render("a_very_long_identifier_without_any_break_points_at_all_1234567890\n\n| a | b |\n|---|---|\n| 1 | 2 |")
    expect(html).toContain("[overflow-wrap:anywhere]")
    expect(html).toMatch(/<div class="[^"]*overflow-x-auto[^"]*"><table/)
  })

  it("does not load remote images from agent text", () => {
    const html = render("![tracker](https://example.com/pixel.png)")
    expect(html).not.toContain("<img")
    expect(html).toContain("tracker")
  })

  it("renders nothing for an empty reply", () => {
    expect(render("")).toMatch(/^<div class="[^"]*"><\/div>$/)
  })

  it("never navigates the webview for links that are not external http(s)", () => {
    for (const markdown of ["[x](/settings)", "[x](javascript:alert(1))", "[x](mailto:a@b.co)", "[x](file:///etc/passwd)"]) {
      const html = render(markdown)
      expect(html).not.toContain("<a ")
      expect(html).toContain(">x<")
    }
  })

  it("resolves reference-style links defined in another paragraph", () => {
    const html = render("See [docs][1]\n\nMore text\n\n[1]: https://example.com/docs")
    expect(html).toContain('href="https://example.com/docs"')
    expect(html).not.toContain("[docs][1]")
  })
})

describe("splitMarkdownBlocks", () => {
  it("splits on blank lines but keeps fenced code and indented continuations together", () => {
    expect(splitMarkdownBlocks("one\n\ntwo")).toEqual(["one", "two"])
    expect(splitMarkdownBlocks("```\na\n\nb\n```\n\nafter")).toEqual(["```\na\n\nb\n```", "after"])
    expect(splitMarkdownBlocks("- a\n\n  more\n\n- b")).toEqual(["- a\n\n  more", "- b"])
  })

  it("keeps an unterminated fence in one growing block while streaming", () => {
    expect(splitMarkdownBlocks("intro\n\n```ts\nconst a = 1\n\nconst b")).toEqual(["intro", "```ts\nconst a = 1\n\nconst b"])
  })

  it("does not open a fence for inline triple backticks", () => {
    expect(splitMarkdownBlocks("```foo``` bar\n\nnext")).toEqual(["```foo``` bar", "next"])
  })

  it("drops blank-only input", () => {
    expect(splitMarkdownBlocks("\n  \n")).toEqual([])
  })
})
