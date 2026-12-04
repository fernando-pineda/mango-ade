import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import type { AgentProvider } from "@/lib/ipc"
import { ProgramIcon } from "@/sidebar/programs"

import { authBadge, ProviderPicker, sortProviders } from "./new-agent-dialog"

const SAMPLE_PROVIDERS: AgentProvider[] = [
  {
    id: "gemini",
    label: "Gemini CLI",
    program: "gemini",
    binaryPath: null,
    installed: false,
    authStatus: "not_installed",
    defaultCommand: ["gemini"],
    loginHint: "gemini",
    installHint: "npm install -g @google/gemini-cli",
    transports: ["acp"],
  },
  {
    id: "codex",
    label: "Codex",
    program: "codex",
    binaryPath: "/usr/local/bin/codex",
    installed: true,
    authStatus: "signed_out",
    defaultCommand: ["codex"],
    loginHint: "codex login",
    installHint: "npm install -g @openai/codex",
    transports: ["direct", "acp"],
  },
  {
    id: "claude-code",
    label: "Claude Code",
    program: "claude",
    binaryPath: "/usr/local/bin/claude",
    installed: true,
    authStatus: "signed_in",
    defaultCommand: ["claude"],
    loginHint: "claude auth login",
    installHint: "npm install -g @anthropic-ai/claude-code",
    transports: ["acp", "direct"],
  },
  {
    id: "cursor",
    label: "Cursor",
    program: "cursor-agent",
    binaryPath: "/usr/local/bin/cursor-agent",
    installed: true,
    authStatus: "unknown",
    defaultCommand: ["cursor-agent"],
    loginHint: "cursor-agent login",
    installHint: "curl https://cursor.com/install -fsS | bash",
    transports: ["acp"],
  },
]

describe("ProviderPicker and auth badges", () => {
  it("sorts installed signed-in providers first, then installed, then not installed", () => {
    const ordered = sortProviders(SAMPLE_PROVIDERS)
    expect(ordered.map((item) => item.id)).toEqual(["claude-code", "cursor", "codex", "gemini"])
  })

  it("maps every auth status to an English badge label", () => {
    expect(authBadge("signed_in").label).toBe("Signed in")
    expect(authBadge("signed_out").label).toBe("Sign in needed")
    expect(authBadge("unknown").label).toBe("Installed")
    expect(authBadge("not_installed").label).toBe("Not installed")
    expect(authBadge("signed_in").variant).toBe("positive")
    expect(authBadge("signed_out").variant).toBe("warning")
    expect(authBadge("unknown").variant).toBe("info")
    expect(authBadge("not_installed").variant).toBe("neutral")
  })

  it("renders provider options, status badges, login hint for signed-out selection, and custom command option", () => {
    const ordered = sortProviders(SAMPLE_PROVIDERS)
    const html = renderToStaticMarkup(
      <ProviderPicker
        loading={false}
        providers={ordered}
        selectedId="codex"
        onSelectCustom={() => {}}
        onSelectProvider={() => {}}
      />,
    )
    expect(html).toContain('data-slot="provider-picker"')
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*data-provider-id="codex"/)
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*data-provider-id="claude-code"/)
    expect(html).toContain("Claude Code")
    expect(html).toContain("Signed in")
    expect(html).toContain("Codex")
    expect(html).toContain("Sign in needed")
    expect(html).toContain("Sign in with: codex login")
    expect(html).toContain("Cursor")
    expect(html).toContain("Installed")
    expect(html).toContain("Gemini CLI")
    expect(html).toContain("Not installed")
    expect(html).toContain("Custom command")
  })
})

describe("ProgramIcon built-in provider marks", () => {
  it("renders SVG marks for all seven CLI providers and falls back to terminal icon", () => {
    for (const program of ["claude", "codex", "opencode", "agy", "cursor-agent", "gemini", "vibe"]) {
      const html = renderToStaticMarkup(<ProgramIcon program={program} size={14} />)
      expect(html).toContain("<svg")
    }
    expect(renderToStaticMarkup(<ProgramIcon program={null} size={14} />)).toContain(">terminal<")
  })
})