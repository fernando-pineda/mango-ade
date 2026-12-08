import { Terminal } from "@xterm/xterm"
import { describe, expect, it, vi } from "vitest"

import type { EntryKind } from "@/lib/ipc"

import { findLinks, linkAt, linksForLine, parseFileUri, readLogicalLine, resolvePath } from "./links"

function targets(text: string) {
  return findLinks(text).map(({ kind, target }) => [kind, target])
}

function fakeLines(rows: string[], wrapped: boolean[]) {
  return (y: number) => {
    const row = rows[y]
    if (row === undefined) return undefined
    const cells = Array.from(row)
    return {
      length: cells.length,
      isWrapped: wrapped[y] ?? false,
      getCell: (x: number) => {
        const chars = cells[x]
        return chars === undefined ? undefined : { getChars: () => (chars === "\0" ? "" : chars), getWidth: () => (chars === "\0" ? 0 : 1) }
      },
    }
  }
}

describe("findLinks", () => {
  it("finds each path form and drops a line and column suffix", () => {
    expect(targets("/etc/hosts ~/notes.md ./run.sh ../up/x src/main.rs README.md")).toEqual([
      ["path", "/etc/hosts"],
      ["path", "~/notes.md"],
      ["path", "./run.sh"],
      ["path", "../up/x"],
      ["path", "src/main.rs"],
      ["path", "README.md"],
    ])
    expect(targets("error at src/lib.rs:12:5: oops")).toEqual([["path", "src/lib.rs"]])
    expect(targets("see /var/log/app.log:40.")).toEqual([["path", "/var/log/app.log"]])
  })

  it("trims quotes, brackets and trailing punctuation around a path", () => {
    expect(targets(`open "/tmp/a b" ('./x.ts'), [lib/y.rs]; z.json.`)).toEqual([
      ["path", "/tmp/a"],
      ["path", "./x.ts"],
      ["path", "lib/y.rs"],
      ["path", "z.json"],
    ])
  })

  it("does not treat plain words, numbers or a lone slash as paths", () => {
    expect(targets("hello world 3.14 / // version 1.2.3 modified:")).toEqual([])
  })

  it("finds http and https URLs and trims trailing punctuation and unbalanced brackets", () => {
    expect(targets("docs: https://example.com/a?b=1, (see http://x.io/p). ok")).toEqual([
      ["url", "https://example.com/a?b=1"],
      ["url", "http://x.io/p"],
    ])
    expect(targets("https://en.wikipedia.org/wiki/Mango_(fruit)")).toEqual([["url", "https://en.wikipedia.org/wiki/Mango_(fruit)"]])
  })

  it("does not report the path inside a URL, nor other schemes as paths", () => {
    expect(targets("https://host/src/main.rs ftp://host/a/b")).toEqual([["url", "https://host/src/main.rs"]])
  })

  it("stops at 32 candidates on one line", () => {
    expect(findLinks(Array.from({ length: 40 }, (_, index) => `f${String(index)}.rs`).join(" "))).toHaveLength(32)
  })

  it("reports string offsets of the link text", () => {
    expect(findLinks("x /a/b:3 y")).toEqual([{ start: 2, end: 6, kind: "path", target: "/a/b" }])
  })
})

describe("resolvePath", () => {
  it("resolves absolute, home and relative paths and normalizes dots", () => {
    expect(resolvePath("/etc/./hosts", "/w", "/home/me")).toBe("/etc/hosts")
    expect(resolvePath("~/notes.md", "/w", "/home/me")).toBe("/home/me/notes.md")
    expect(resolvePath("src/main.rs", "/w/repo", "/home/me")).toBe("/w/repo/src/main.rs")
    expect(resolvePath("../up/x", "/w/repo/", "/home/me")).toBe("/w/up/x")
    expect(resolvePath("../../../..", "/w", "/home/me")).toBe("/")
  })
})

describe("parseFileUri", () => {
  it("ignores the host name and decodes the path", () => {
    expect(parseFileUri("file://dev-server/etc/hostname")).toBe("/etc/hostname")
    expect(parseFileUri("file://localhost/tmp/x")).toBe("/tmp/x")
    expect(parseFileUri("file:///tmp/my%20file.txt")).toBe("/tmp/my file.txt")
  })

  it("normalizes slashes and dots in the path", () => {
    expect(parseFileUri("file://host/home/me/proj/")).toBe("/home/me/proj")
    expect(parseFileUri("file:///tmp//a/./b")).toBe("/tmp/a/b")
  })

  it("refuses other schemes and broken encodings", () => {
    expect(parseFileUri("https://example.com/a")).toBeNull()
    expect(parseFileUri("file://host")).toBeNull()
    expect(parseFileUri("file:///bad%zz")).toBeNull()
  })
})

describe("readLogicalLine and linksForLine", () => {
  it("joins wrapped rows and skips the second cell of a wide character", () => {
    const getLine = fakeLines(["ab界\0 /tm", "p/x.rs   ", "next"], [false, true, false])
    const line = readLogicalLine(getLine, 1)
    expect(line.text).toBe("ab界 /tmp/x.rs   ")
    expect(line.positions[3]).toEqual({ x: 5, y: 1 })
    expect(line.positions[7]).toEqual({ x: 1, y: 2 })
  })

  it("keeps existing paths and URLs on the hovered row, with ranges across a wrap", async () => {
    const line = readLogicalLine(fakeLines(["see /tm", "p/x.rs gone.rs https://a.io"], [false, true]), 0)
    const kinds = vi.fn((paths: string[]) => Promise.resolve(paths.map((path): EntryKind | null => (path === "/tmp/x.rs" ? "file" : null))))
    const links = await linksForLine(line, 1, (target) => resolvePath(target, "/w", "/home/me"), kinds)
    expect(kinds.mock.calls).toEqual([[["/tmp/x.rs"]]])
    expect(links).toEqual([
      { range: { start: { x: 5, y: 1 }, end: { x: 6, y: 2 } }, text: "/tmp/x.rs", target: "/tmp/x.rs", kind: "file" },
    ])
    const second = await linksForLine(line, 2, (target) => resolvePath(target, "/w", "/home/me"), kinds)
    expect(second.map((link) => [link.kind, link.target])).toEqual([
      ["file", "/tmp/x.rs"],
      ["url", "https://a.io"],
    ])
  })

  it("still returns URLs when the path check fails", async () => {
    const kinds = vi.fn(() => Promise.reject(new Error("unreachable")))
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    const links = await linksForLine(readLogicalLine(fakeLines(["/etc/hosts http://a.io"], []), 0), 1, (target) => target, kinds)
    expect(links.map((link) => link.target)).toEqual(["http://a.io"])
    logged.mockRestore()
  })

  it("checks no path when paths are off and still returns URLs", async () => {
    const kinds = vi.fn()
    const links = await linksForLine(readLogicalLine(fakeLines(["/etc/hosts http://a.io"], []), 0), 1, null, kinds)
    expect(kinds).not.toHaveBeenCalled()
    expect(links.map((link) => link.target)).toEqual(["http://a.io"])
  })
})

async function terminalWith(output: string, cols = 20) {
  const term = new Terminal({ cols, rows: 6 })
  await new Promise<void>((done) => {
    term.write(output, done)
  })
  const buffer = term.buffer.active
  return (row: number, col: number) =>
    linkAt(
      (y) => buffer.getLine(y),
      row,
      col,
      (id) => term._core._oscLinkService.getLinkData(id)?.uri,
    )
}

describe("linkAt on a real terminal buffer", () => {
  it("returns the OSC 8 hyperlink under the tapped cell even when its text is not a URL", async () => {
    const at = await terminalWith("go \x1b]8;;https://example.com/pr/42\x07pull 42\x1b]8;;\x07 now")
    expect(at(0, 4)).toEqual({ kind: "uri", target: "https://example.com/pr/42" })
    expect(at(0, 10)).toEqual({ kind: "uri", target: "https://example.com/pr/42" })
    expect(at(0, 2)).toBeNull()
    expect(at(0, 12)).toBeNull()
  })

  it("returns an OSC 8 hyperlink on every row it wraps across", async () => {
    const at = await terminalWith("\x1b]8;;file:///home/me/report.pdf\x07" + "r".repeat(30) + "\x1b]8;;\x07")
    expect(at(0, 20)).toEqual({ kind: "uri", target: "file:///home/me/report.pdf" })
    expect(at(1, 5)).toEqual({ kind: "uri", target: "file:///home/me/report.pdf" })
  })

  it("joins a URL that a TUI broke with a hard newline and an indent, from either row", async () => {
    const at = await terminalWith("https://example.com/\r\n  pull/42 is up")
    expect(at(0, 3)).toEqual({ kind: "url", target: "https://example.com/pull/42" })
    expect(at(1, 5)).toEqual({ kind: "url", target: "https://example.com/pull/42" })
    expect(at(1, 13)).toBeNull()
  })

  it("joins a URL hard-broken over three rows", async () => {
    const at = await terminalWith("https://example.com/\r\naaaaaaaaaaaaaaaaaaaa\r\nb.html")
    expect(at(2, 2)).toEqual({ kind: "url", target: "https://example.com/aaaaaaaaaaaaaaaaaaaab.html" })
  })

  it("finds a soft-wrapped URL on both rows", async () => {
    const at = await terminalWith("see https://example.com/a/long/path")
    expect(at(0, 8)).toEqual({ kind: "url", target: "https://example.com/a/long/path" })
    expect(at(1, 3)).toEqual({ kind: "url", target: "https://example.com/a/long/path" })
  })

  it("does not join rows when the URL ends before the edge or the full row holds no URL", async () => {
    const short = await terminalWith("see https://a.io/x\r\nnext.md")
    expect(short(0, 8)).toEqual({ kind: "url", target: "https://a.io/x" })
    expect(short(1, 2)).toEqual({ kind: "path", target: "next.md" })

    const plain = await terminalWith("aaaaaaaaaaaaaaaaaaaa\r\nhttps://b.io")
    expect(plain(1, 3)).toEqual({ kind: "url", target: "https://b.io" })
    expect(plain(0, 3)).toBeNull()
  })
})
