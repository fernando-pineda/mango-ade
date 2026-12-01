import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}))

import { Dialog } from "@/components/ui/dialog"
import { EntryForm } from "@/vault/entry-dialog"

import { MachinesSection } from "./machines-section"

describe("MachinesSection Host connection form", () => {
  it("renders Host connection Address and Name inputs using shadcn Input", () => {
    const html = renderToStaticMarkup(
      <MachinesSection
        settings={{
          host: { address: "100.64.0.7:62646", name: "vps" },
          hostError: null,
          skillFolders: ["~/.agents/skills/mango"],
          appVersion: "1.1.1",
          protocolVersion: 1,
        }}
        onSaved={() => {}}
      />,
    )

    expect(html).toContain("Host connection")
    expect(html).toContain('data-host-form="true"')
    expect(html).toContain('name="address"')
    expect(html).toContain('value="100.64.0.7:62646"')
    expect(html).toContain('placeholder="100.64.0.7 or 100.64.0.7:4433"')
    expect(html).toContain('name="name"')
    expect(html).toContain('value="vps"')
    expect(html).toContain('data-slot="input"')
    expect(html).not.toContain("halo-input")
  })
})

describe("Vault EntryForm inputs", () => {
  it("renders InputGroup password toggle and shadcn Textarea", () => {
    const html = renderToStaticMarkup(
      <Dialog open>
        <EntryForm editing={null} initialName="" place="local" onSaved={() => {}} />
      </Dialog>,
    )

    expect(html).toContain('data-slot="input"')
    expect(html).toContain('data-slot="input-group"')
    expect(html).toContain('data-align="inline-end"')
    expect(html).toContain('aria-label="Show password"')
    expect(html).toContain('data-slot="textarea"')
    expect(html).not.toContain("halo-input")
    expect(html).not.toContain("animated-textarea")
  })
})