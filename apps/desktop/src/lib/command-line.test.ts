import { describe, expect, it } from "vitest"

import { LOGIN_SHELL, shellLine } from "./command-line"

describe("new agent command line", () => {
  it("sends plain words as the program and its arguments", () => {
    expect(shellLine("fake-agent")).toEqual(["fake-agent"])
    expect(shellLine("  /opt/bin/fake-agent  --model=x   a.b:c,d@e%f+g ")).toEqual([
      "/opt/bin/fake-agent",
      "--model=x",
      "a.b:c,d@e%f+g",
    ])
  })

  it("runs anything with shell syntax through sh -c", () => {
    const lines = [
      "FAKE_MODE=auto fake-agent",
      'fake-agent "two words"',
      "fake-agent 'quoted'",
      "fake-agent | tee log",
      "fake-agent; ls",
      "fake-agent && ls",
      "fake-agent > log",
      "~/bin/fake-agent",
      "echo $HOME",
      "ls *.md",
      "fake-agent \\ x",
      "(fake-agent)",
    ]
    for (const line of lines) expect(shellLine(line)).toEqual(["sh", "-c", line])
  })

  it("opens a login shell for an empty line", () => {
    expect(shellLine("   ")).toEqual(LOGIN_SHELL)
  })
})
