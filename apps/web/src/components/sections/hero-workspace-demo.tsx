import { useState, type ReactNode } from "react"
import { AnimatePresence, motion } from "motion/react"
import { ArrowUp } from "@/components/animate-ui/icons/arrow-up"
import { Bell } from "@/components/animate-ui/icons/bell"
import { Bot } from "@/components/animate-ui/icons/bot"
import { Check } from "@/components/animate-ui/icons/check"
import { ChevronDown } from "@/components/animate-ui/icons/chevron-down"
import { Eye } from "@/components/animate-ui/icons/eye"
import { Folder } from "@/components/animate-ui/icons/folder"
import { Globe } from "@/components/animate-ui/icons/globe"
import { Key } from "@/components/animate-ui/icons/key"
import { Layers } from "@/components/animate-ui/icons/layers"
import { Plus } from "@/components/animate-ui/icons/plus"
import { RefreshCw } from "@/components/animate-ui/icons/refresh-cw"
import { Search } from "@/components/animate-ui/icons/search"
import { Settings } from "@/components/animate-ui/icons/settings"
import { Terminal } from "@/components/animate-ui/icons/terminal"
import { TriangleAlert } from "@/components/animate-ui/icons/triangle-alert"
import { MangoMark, ShieldIcon, SmartphoneIcon, WrenchIcon } from "@/components/icons/brand-icons"
import { FeatureBadge } from "@/components/ui/feature-badge"
import {
  AGENT_ROWS,
  DISPLAY_ACTIONS,
  REMOTE_FILES,
  TIMELINE_EVENTS,
  VAULT_ENTRIES,
  type BadgeTone,
  type HeroTabId,
} from "@/data/homepage"
import { cn } from "@/lib/cn"

interface SidebarTabDef {
  readonly id: HeroTabId
  readonly label: string
  readonly tone: BadgeTone
  readonly icon: ReactNode
}

const SIDEBAR_TABS: readonly SidebarTabDef[] = [
  { id: "agents", label: "Agents", tone: "orange", icon: <Terminal size={12} /> },
  { id: "displays", label: "Displays", tone: "emerald", icon: <Globe size={12} /> },
  { id: "bots", label: "Bots", tone: "violet", icon: <Bot size={12} /> },
  { id: "files", label: "Files", tone: "sky", icon: <Folder size={12} /> },
  { id: "vault", label: "Vault", tone: "amber", icon: <Key size={12} /> },
  { id: "timeline", label: "Timeline", tone: "fuchsia", icon: <Layers size={12} /> },
  { id: "ios", label: "iOS", tone: "rose", icon: <SmartphoneIcon className="size-3" /> },
]

interface HeroWorkspaceDemoProps {
  readonly activeTab: HeroTabId
  readonly onSelectTab: (tab: HeroTabId) => void
}

function statusDotClass(status: "working" | "waiting" | "done"): string {
  if (status === "working") return "bg-emerald-500"
  if (status === "waiting") return "bg-amber-400"
  return "bg-neutral-500"
}

function latencyToneClass(latency: string): string {
  const num = Number.parseFloat(latency)
  if (num < 1) return "text-emerald-500 dark:text-emerald-400"
  if (num < 1.7) return "text-amber-500 dark:text-amber-400"
  return "text-orange-500 dark:text-orange-400"
}

function AgentsTabView() {
  const [placeFilter, setPlaceFilter] = useState<"All" | "Host" | "Local">("All")
  const [workingOnly, setWorkingOnly] = useState(false)
  const [selectedId, setSelectedId] = useState(AGENT_ROWS[0]?.id ?? "orchestrator")

  const filtered = AGENT_ROWS.filter((row) => {
    if (placeFilter !== "All" && row.place !== placeFilter) return false
    if (workingOnly && row.status !== "working") return false
    return true
  })

  const activeAgent =
    filtered.find((row) => row.id === selectedId) ?? filtered[0] ?? AGENT_ROWS[0]

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <FeatureBadge tone="orange">
            <Terminal size={12} />
          </FeatureBadge>
          <span className="text-sm font-medium text-foreground">Agents</span>
        </div>

        <div className="flex items-center gap-1 rounded-full bg-muted/60 p-0.5 text-xs">
          {(["All", "Host", "Local"] as const).map((place) => (
            <button
              key={place}
              type="button"
              onClick={() => {
                setPlaceFilter(place)
              }}
              className={cn(
                "cursor-pointer rounded-full px-2.5 py-1 transition-colors",
                placeFilter === place
                  ? "bg-card text-foreground shadow-(--custom-shadow)"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {place}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex h-8 items-center gap-2 rounded-full border border-border/70 bg-background/60 px-3 text-xs text-muted-foreground">
            <Search size={13} />
            <span>prod-vps · Tailscale QUIC</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setWorkingOnly((prev) => !prev)
            }}
            className={cn(
              "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs transition-colors",
              workingOnly
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                : "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground",
            )}
          >
            <span className="size-1.5 rounded-full bg-emerald-500" />
            <span>Working only</span>
          </button>
        </div>

        <span className="hidden font-mono text-[11px] text-muted-foreground sm:inline">
          6 holders warm · 0.02% idle CPU
        </span>
      </div>

      <div className="mt-4">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center border-b border-border/60 pb-2 text-xs font-medium text-muted-foreground sm:grid-cols-[minmax(0,1.9fr)_72px_84px_82px_68px]">
          <span>Session</span>
          <span className="hidden text-right sm:block">Place</span>
          <span className="hidden text-right sm:block">RAM</span>
          <span className="text-right">Latency</span>
          <span className="hidden text-right sm:block">Updated</span>
        </div>

        <div className="divide-y divide-border/40">
          {filtered.map((row) => {
            const isSelected = activeAgent?.id === row.id
            return (
              <button
                key={row.id}
                type="button"
                onClick={() => {
                  setSelectedId(row.id)
                }}
                className={cn(
                  "grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center py-2.5 text-left transition-colors sm:grid-cols-[minmax(0,1.9fr)_72px_84px_82px_68px]",
                  isSelected ? "bg-muted/45" : "hover:bg-muted/25",
                )}
              >
                <div className="min-w-0 pr-3 pl-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        statusDotClass(row.status),
                      )}
                    />
                    <span className="shrink-0 text-[13px] font-medium text-foreground">
                      {row.name}
                    </span>
                    <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                      {row.statusText}
                    </span>
                    {row.mobileViewing ? (
                      <span
                        title="Viewing on iPhone"
                        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-600 dark:text-sky-400"
                      >
                        <SmartphoneIcon className="size-2.5" />
                        <span>iOS</span>
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-1 flex items-center gap-2.5 truncate pl-3.5 font-mono text-[11px] text-muted-foreground">
                    <span className="truncate">{row.branch}</span>
                    {row.parent ? (
                      <span className="hidden truncate sm:inline">parent: {row.parent}</span>
                    ) : null}
                  </div>
                </div>
                <span className="hidden text-right text-xs text-muted-foreground sm:block">
                  {row.place}
                </span>
                <span className="hidden text-right font-mono text-xs tabular-nums text-foreground sm:block">
                  {row.ram}
                </span>
                <span
                  className={cn(
                    "pr-1 text-right font-mono text-xs tabular-nums sm:pr-0",
                    latencyToneClass(row.latency),
                  )}
                >
                  {row.latency}
                </span>
                <span className="hidden pr-1 text-right text-xs tabular-nums text-muted-foreground sm:block">
                  {row.age}
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {activeAgent ? (
        <div className="mt-4 rounded-xl border border-border/60 bg-sidebar/90 p-3 font-mono text-[11.5px] leading-relaxed">
          <div className="mb-2 flex items-center justify-between text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <Terminal size={12} className="text-amber-500" />
              <span>
                {activeAgent.name} ({activeAgent.place.toLowerCase()})
              </span>
            </span>
            <span>PTY warm · instant switch</span>
          </div>
          <div className="space-y-0.5 text-foreground/90">
            {activeAgent.terminalLines.map((line) => (
              <div
                key={line}
                className={cn(
                  "truncate",
                  line.startsWith("$") ? "text-amber-500 dark:text-amber-400" : "text-muted-foreground",
                )}
              >
                {line}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function DisplaysTabView() {
  const [ownerControl, setOwnerControl] = useState(false)

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <FeatureBadge tone="emerald">
            <Globe size={12} />
          </FeatureBadge>
          <span className="text-sm font-medium text-foreground">
            Isolated Display · display-qa (:42)
          </span>
        </div>

        <button
          type="button"
          onClick={() => {
            setOwnerControl((prev) => !prev)
          }}
          className={cn(
            "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors",
            ownerControl
              ? "bg-amber-500/15 text-amber-600 ring-1 ring-amber-500/40 dark:text-amber-400"
              : "bg-secondary text-secondary-foreground shadow-(--custom-shadow-secondary) hover:bg-secondary/80",
          )}
        >
          <Eye size={13} />
          <span>{ownerControl ? "Controlling (agent paused)" : "Take control"}</span>
        </button>
      </div>

      <div className="mt-4 flex items-center gap-2 rounded-lg border border-border/70 bg-background/70 px-3 py-1.5 font-mono text-xs text-muted-foreground">
        <RefreshCw size={12} />
        <span className="truncate text-foreground">https://staging.mango.local/dashboard</span>
        <span className="ml-auto shrink-0 text-[11px] text-emerald-500">1280x800 · H.264</span>
      </div>

      <div className="mt-3 grid flex-1 grid-cols-1 gap-3 lg:grid-cols-[1.45fr_1fr]">
        <div className="relative overflow-hidden rounded-xl border border-border/70 bg-sidebar p-4">
          <div className="flex items-center justify-between border-b border-border/50 pb-2.5">
            <div className="flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-rose-500/70" />
              <span className="size-2 rounded-full bg-amber-500/70" />
              <span className="size-2 rounded-full bg-emerald-500/70" />
            </div>
            <span className="font-mono text-[11px] text-muted-foreground">
              systemd-run --user --scope
            </span>
          </div>

          <div className="mt-4 space-y-3">
            <div className="flex items-center justify-between rounded-lg bg-card p-3 ring-1 ring-border/60">
              <div>
                <div className="text-xs font-medium text-foreground">Staging Deploy Preview</div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  Chrome persistent profile · isolated Xvfb
                </div>
              </div>
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] text-emerald-500">
                200 OK
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-lg bg-card p-3 ring-1 ring-border/60">
                <div className="text-[11px] text-muted-foreground">Input owner</div>
                <div className="mt-1 text-xs font-medium text-foreground">
                  {ownerControl ? "Owner pointer active" : "Agent XTest stream"}
                </div>
              </div>
              <div className="rounded-lg bg-card p-3 ring-1 ring-border/60">
                <div className="text-[11px] text-muted-foreground">Vault fill</div>
                <div className="mt-1 font-mono text-xs text-amber-500">STAGING_TOKEN ••••</div>
              </div>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-border/70 bg-sidebar/70 p-3">
          <div className="text-xs font-medium text-foreground">Action stream</div>
          <div className="mt-2.5 space-y-2">
            {DISPLAY_ACTIONS.map((item) => (
              <div
                key={item.time}
                className="rounded-lg bg-card/80 px-2.5 py-2 font-mono text-[11px] ring-1 ring-border/50"
              >
                <div className="flex items-center justify-between text-muted-foreground">
                  <span>{item.kind}</span>
                  <span>{item.time}</span>
                </div>
                <div className="mt-1 truncate text-foreground">{item.action}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

function BotsTabView() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FeatureBadge tone="violet">
            <Bot size={12} />
          </FeatureBadge>
          <span className="text-sm font-medium text-foreground">Bots · Release Coordinator</span>
        </div>
        <span className="rounded-full bg-violet-500/15 px-2.5 py-0.5 font-mono text-[11px] text-violet-500 dark:text-violet-400">
          ACP · vibe-acp
        </span>
      </div>

      <div className="mt-4 flex flex-1 flex-col gap-3">
        <div className="ml-auto max-w-[78%] rounded-2xl rounded-br-sm bg-secondary px-3.5 py-2.5 text-[13px] text-foreground">
          Check worker-web and worker-ios status, then verify no raw secrets entered any timeline.
        </div>

        <div className="max-w-[85%] space-y-2 rounded-2xl rounded-bl-sm border border-border/70 bg-sidebar/80 p-3.5 text-[13px]">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <WrenchIcon className="text-violet-400" />
            <span className="font-mono">mango session list --json</span>
            <span className="text-emerald-500">14ms</span>
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <ShieldIcon className="text-emerald-400" />
            <span className="font-mono">mango timeline --verify-vault</span>
            <span className="text-emerald-500">0 leaks</span>
          </div>
          <p className="pt-1 leading-relaxed text-foreground">
            Both workers are healthy. <span className="font-mono text-xs">worker-web</span> passed
            Playwright checks on desktop and mobile, and{" "}
            <span className="font-mono text-xs">worker-ios</span> uploaded TestFlight Build 4.
          </p>
        </div>

        <div className="mt-auto flex items-center gap-2 rounded-2xl bg-muted/60 px-3 py-2 shadow-(--custom-shadow)">
          <span className="flex size-7 items-center justify-center rounded-full text-muted-foreground">
            <Plus size={14} />
          </span>
          <span className="text-xs text-muted-foreground">
            Ask Mango Bot to inspect a session or run a check...
          </span>
          <span className="ml-auto flex size-7 items-center justify-center rounded-full bg-foreground text-background">
            <ArrowUp size={14} />
          </span>
        </div>
      </div>
    </div>
  )
}

function FilesTabView() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FeatureBadge tone="sky">
            <Folder size={12} />
          </FeatureBadge>
          <span className="text-sm font-medium text-foreground">Files · /home/dev/mango-ade</span>
        </div>
        <span className="font-mono text-xs text-muted-foreground">Host · resumable QUIC</span>
      </div>

      <div className="mt-4 divide-y divide-border/50 rounded-xl border border-border/60 bg-sidebar/60">
        {REMOTE_FILES.map((file) => (
          <div
            key={file.name}
            className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
          >
            <div className="min-w-0">
              <div className="truncate font-mono text-foreground">{file.name}</div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {file.place} · {file.kind}
              </div>
            </div>
            <div className="shrink-0 text-right font-mono text-muted-foreground">
              <div className="text-foreground">{file.size}</div>
              <div className="text-[11px]">{file.updated}</div>
            </div>
          </div>
        ))}
      </div>

      <div className="mt-auto pt-4">
        <div className="rounded-xl border border-border/60 bg-sidebar p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-medium text-foreground">Downloading Mango-1.0.0-aarch64.dmg</span>
            <span className="font-mono text-sky-500">84% · 42 MB/s</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
            <motion.div
              initial={{ width: "32%" }}
              animate={{ width: "84%" }}
              transition={{ duration: 0.8, ease: "easeOut" }}
              className="h-full rounded-full bg-sky-500"
            />
          </div>
        </div>
      </div>
    </div>
  )
}

function VaultTabView() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FeatureBadge tone="amber">
            <Key size={12} />
          </FeatureBadge>
          <span className="text-sm font-medium text-foreground">Vault · Scoped secret injection</span>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-500">
          <Check size={11} />
          <span>0 bytes in agent context</span>
        </span>
      </div>

      <div className="mt-4 divide-y divide-border/50 rounded-xl border border-border/60 bg-sidebar/60">
        {VAULT_ENTRIES.map((entry) => (
          <div
            key={entry.name}
            className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-3 text-xs"
          >
            <div>
              <div className="font-mono font-medium text-foreground">{entry.name}</div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">{entry.scope}</div>
            </div>
            <div className="flex items-center gap-3">
              <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                {entry.mode}
              </span>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {entry.uses} runs · {entry.lastUsed}
              </span>
            </div>
          </div>
        ))}
      </div>

      <div className="mt-auto pt-4 font-mono text-[11.5px] text-muted-foreground">
        $ mango vault run --entry DAYTONA_API_KEY -- ./scripts/e2e
      </div>
    </div>
  )
}

function TimelineTabView() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FeatureBadge tone="fuchsia">
            <Layers size={12} />
          </FeatureBadge>
          <span className="text-sm font-medium text-foreground">Session Timeline</span>
        </div>
        <span className="font-mono text-xs text-muted-foreground">last 500 events · live</span>
      </div>

      <div className="mt-4 space-y-2.5">
        {TIMELINE_EVENTS.map((event) => (
          <div
            key={event.time + event.actor}
            className="flex items-start justify-between gap-3 rounded-xl border border-border/60 bg-sidebar/70 px-3.5 py-2.5 text-xs"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-mono font-medium text-foreground">{event.actor}</span>
                <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                  {event.badge}
                </span>
              </div>
              <p className="mt-1 text-muted-foreground">{event.text}</p>
            </div>
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
              {event.time}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function IosTabView() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FeatureBadge tone="rose">
            <SmartphoneIcon className="size-3" />
          </FeatureBadge>
          <span className="text-sm font-medium text-foreground">iOS Companion · iPhone 16 Pro</span>
        </div>
        <span className="inline-flex items-center gap-1.5 text-xs text-emerald-500">
          <span className="size-1.5 rounded-full bg-emerald-500" />
          <span>Host QUIC live</span>
        </span>
      </div>

      <div className="mt-4 grid flex-1 grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col justify-between rounded-2xl border border-border/70 bg-black p-4 text-white">
          <div className="flex items-center justify-between text-[11px] text-neutral-400">
            <span className="font-medium text-white">orchestrator</span>
            <span>Tailscale · 44x32</span>
          </div>
          <div className="my-4 space-y-1 font-mono text-[11px] text-neutral-300">
            <div className="text-amber-400">$ mango status waiting</div>
            <div>PR #68 checks green (94/94)</div>
            <div>Ready to review homepage diff?</div>
          </div>
          <div className="flex items-center gap-1.5">
            {["Esc", "Tab", "Ctrl", "↑", "↓"].map((key) => (
              <span
                key={key}
                className="rounded-md bg-neutral-900 px-2 py-1 font-mono text-[10px] text-neutral-300 ring-1 ring-white/10"
              >
                {key}
              </span>
            ))}
          </div>
        </div>

        <div className="flex flex-col justify-between gap-3">
          <div className="rounded-xl border border-border/70 bg-sidebar/80 p-3.5">
            <div className="flex items-center gap-2 text-xs font-medium text-foreground">
              <Bell size={13} className="text-amber-500" />
              <span>Mango needs you</span>
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              worker-ios is waiting: TestFlight Build 4 uploaded and ready for review.
            </p>
            <div className="mt-3 flex items-center gap-2">
              <span className="rounded-full bg-foreground px-2.5 py-1 text-[11px] font-medium text-background">
                Quick Reply
              </span>
              <span className="rounded-full bg-muted px-2.5 py-1 text-[11px] text-muted-foreground">
                Open Session
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-border/70 bg-sidebar/80 p-3.5 text-xs">
            <div className="flex items-center gap-2 font-medium text-foreground">
              <TriangleAlert size={13} className="text-sky-500" />
              <span>Desktop Handoff Safe</span>
            </div>
            <p className="mt-1 text-muted-foreground">
              Entering this session on Mac preserves your mobile PTY grid until you confirm takeover.
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}

export function HeroWorkspaceDemo({ activeTab, onSelectTab }: HeroWorkspaceDemoProps) {
  return (
    <motion.div
      id="workspace-demo"
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.55, delay: 0.16, ease: [0.22, 1, 0.36, 1] }}
      className="mx-auto mt-12 w-full max-w-7xl px-5 sm:px-8"
    >
      <div className="overflow-hidden rounded-2xl bg-sidebar p-2 shadow-(--custom-shadow-chrome) ring-1 ring-border/70">
        <div className="mb-2 flex items-center gap-1.5 overflow-x-auto pb-1 md:hidden">
          {SIDEBAR_TABS.map((tab) => {
            const active = activeTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  onSelectTab(tab.id)
                }}
                className={cn(
                  "flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors",
                  active
                    ? "bg-card text-foreground shadow-(--custom-shadow)"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <FeatureBadge tone={tab.tone} className="size-4">
                  {tab.icon}
                </FeatureBadge>
                <span>{tab.label}</span>
              </button>
            )
          })}
        </div>

        <div className="grid min-h-[536px] grid-cols-1 gap-2 md:grid-cols-[204px_1fr]">
          <aside className="hidden flex-col justify-between p-2 md:flex">
            <div>
              <div className="flex items-center justify-between rounded-lg px-2 py-1.5 text-sm font-medium text-foreground">
                <span className="flex items-center gap-2">
                  <MangoMark className="size-5 rounded-[5px]" />
                  <span>prod-vps</span>
                </span>
                <ChevronDown size={14} className="text-muted-foreground" />
              </div>

              <div className="mt-3 space-y-0.5">
                {SIDEBAR_TABS.map((tab) => {
                  const active = activeTab === tab.id
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        onSelectTab(tab.id)
                      }}
                      className={cn(
                        "relative flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px] transition-colors",
                        active ? "text-foreground font-medium" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {active ? (
                        <motion.span
                          layoutId="hero-sidebar-active"
                          transition={{ type: "spring", stiffness: 460, damping: 36 }}
                          className="absolute inset-0 rounded-lg bg-secondary/90 shadow-(--custom-shadow)"
                        />
                      ) : null}
                      <span className="relative z-10 flex items-center gap-2.5">
                        <FeatureBadge tone={tab.tone}>{tab.icon}</FeatureBadge>
                        <span>{tab.label}</span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="space-y-1 border-t border-border/50 pt-3 text-[13px] text-muted-foreground">
              <div className="flex items-center gap-2.5 rounded-lg px-2 py-1">
                <Key size={14} />
                <span>Tailscale</span>
                <span className="ml-auto size-1.5 rounded-full bg-emerald-500" />
              </div>
              <div className="flex items-center gap-2.5 rounded-lg px-2 py-1">
                <Settings size={14} />
                <span>Settings</span>
              </div>
              <div className="flex items-center gap-2.5 rounded-lg px-2 py-1 text-foreground">
                <span className="flex size-5 items-center justify-center rounded-full bg-secondary text-[10px] font-semibold">
                  FP
                </span>
                <span>fernando</span>
              </div>
            </div>
          </aside>

          <div className="rounded-xl bg-card p-5 shadow-(--custom-shadow) ring-1 ring-border/50">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
                className="h-full"
              >
                {activeTab === "agents" ? <AgentsTabView /> : null}
                {activeTab === "displays" ? <DisplaysTabView /> : null}
                {activeTab === "bots" ? <BotsTabView /> : null}
                {activeTab === "files" ? <FilesTabView /> : null}
                {activeTab === "vault" ? <VaultTabView /> : null}
                {activeTab === "timeline" ? <TimelineTabView /> : null}
                {activeTab === "ios" ? <IosTabView /> : null}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </div>
    </motion.div>
  )
}
