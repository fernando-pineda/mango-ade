import React from "react";
import {
  Check,
  Folder,
  Globe,
  KeyRound,
  MousePointerClick,
  Plus,
  Send,
  Settings,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import { interpolate } from "remotion";
import { inter, MANGO, mono, u } from "../theme";
import {
  AgentState,
  BotAvatarGraphic,
  MacCursor,
  MangoLogo,
  StateIndicator,
} from "./MangoBrand";

export interface DesktopWindowState {
  frame: number;
  selectedSession: "launch-video" | "release-v1" | "split-workers";
  activeTab: "terminal" | "browser";
  browserOpenProgress: number;
  controlling: boolean;
  takeControlHover: boolean;
  botModalProgress: number;
  botTypedChars: number;
  botSubmitted: boolean;
  botStreamProgress: number;
  botOpenBtnHover: boolean;
  workersSpawned: boolean;
  cursor: {
    x: number;
    y: number;
    opacity: number;
    clicking: boolean;
    ripple: number;
  };
}

export const DESKTOP_W = u(1160);
export const DESKTOP_H = u(730);
export const BOT_PROMPT = "Spin up api-worker and ui-worker on VPS, run checks";

interface SidebarAgent {
  id: string;
  name: string;
  place?: "VPS" | "Mac";
  state: AgentState;
  depth: number;
  isLastChild?: boolean;
  hasChildren?: boolean;
  age: string;
}

const BASE_AGENTS: SidebarAgent[] = [
  { id: "release-v1", name: "release-v1", place: "VPS", state: "working", depth: 0, hasChildren: true, age: "now" },
  { id: "api-tests", name: "api-tests", state: "done", depth: 1, age: "2m" },
  { id: "ios-build", name: "ios-build", state: "working", depth: 1, isLastChild: true, age: "1m" },
  { id: "launch-video", name: "launch-video", place: "Mac", state: "working", depth: 0, age: "now" },
  { id: "auth-refactor", name: "auth-refactor", place: "VPS", state: "waiting", depth: 0, age: "4m" },
  { id: "docs-sync", name: "docs-sync", place: "Mac", state: "unseen", depth: 0, age: "11m" },
];

const SPAWNED_AGENTS: SidebarAgent[] = [
  { id: "release-v1", name: "release-v1", place: "VPS", state: "working", depth: 0, hasChildren: true, age: "now" },
  { id: "api-worker", name: "api-worker", state: "working", depth: 1, age: "now" },
  { id: "ui-worker", name: "ui-worker", state: "working", depth: 1, isLastChild: true, age: "now" },
  { id: "launch-video", name: "launch-video", place: "Mac", state: "done", depth: 0, age: "1m" },
  { id: "auth-refactor", name: "auth-refactor", place: "VPS", state: "waiting", depth: 0, age: "4m" },
  { id: "docs-sync", name: "docs-sync", place: "Mac", state: "unseen", depth: 0, age: "11m" },
];

const TerminalLine: React.FC<{
  prefix?: string;
  prefixColor?: string;
  text: string;
  color?: string;
  dim?: string;
}> = ({ prefix, prefixColor = MANGO.emerald, text, color = MANGO.fg, dim }) => (
  <div
    style={{
      display: "flex",
      alignItems: "baseline",
      gap: u(8),
      lineHeight: 1.62,
      whiteSpace: "pre",
    }}
  >
    {prefix ? <span style={{ color: prefixColor, fontWeight: 600 }}>{prefix}</span> : null}
    <span style={{ color }}>{text}</span>
    {dim ? <span style={{ color: MANGO.fgDim }}>{dim}</span> : null}
  </div>
);

export const MangoDesktopWindow: React.FC<DesktopWindowState> = ({
  frame,
  selectedSession,
  activeTab,
  browserOpenProgress,
  controlling,
  takeControlHover,
  botModalProgress,
  botTypedChars,
  botSubmitted,
  botStreamProgress,
  botOpenBtnHover,
  workersSpawned,
  cursor,
}) => {
  const agents = workersSpawned ? SPAWNED_AGENTS : BASE_AGENTS;
  const caretOn = Math.floor(frame / 18) % 2 === 0;
  const drawerW = interpolate(browserOpenProgress, [0, 1], [0, u(430)]);
  const drawerOpacity = interpolate(browserOpenProgress, [0, 0.35], [0, 1], {
    extrapolateRight: "clamp",
  });

  const modalScale = interpolate(botModalProgress, [0, 1], [0.94, 1]);
  const modalY = interpolate(botModalProgress, [0, 1], [u(16), 0]);
  const modalOpacity = interpolate(botModalProgress, [0, 0.3], [0, 1], {
    extrapolateRight: "clamp",
  });

  const activeTitle =
    selectedSession === "launch-video"
      ? "launch-video"
      : selectedSession === "split-workers"
        ? "api-worker + ui-worker"
        : "release-v1";

  return (
    <div
      style={{
        position: "relative",
        width: DESKTOP_W,
        height: DESKTOP_H,
        borderRadius: u(15),
        backgroundColor: MANGO.bg,
        border: `${u(1.2)}px solid rgba(255, 255, 255, 0.13)`,
        boxShadow: `0 ${u(44)}px ${u(110)}px rgba(0, 0, 0, 0.22), 0 ${u(10)}px ${u(30)}px rgba(0, 0, 0, 0.14)`,
        overflow: "hidden",
        display: "flex",
        fontFamily: inter.fontFamily,
        color: MANGO.fg,
      }}
    >
      <aside
        style={{
          width: u(254),
          height: "100%",
          backgroundColor: MANGO.sidebar,
          borderRight: `${u(1)}px solid ${MANGO.border}`,
          display: "flex",
          flexDirection: "column",
          flexShrink: 0,
        }}
      >
        <div
          style={{
            height: u(42),
            paddingLeft: u(16),
            paddingRight: u(14),
            display: "flex",
            alignItems: "center",
            gap: u(14),
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: u(8) }}>
            <div style={{ width: u(12), height: u(12), borderRadius: "50%", backgroundColor: "#FF5F56" }} />
            <div style={{ width: u(12), height: u(12), borderRadius: "50%", backgroundColor: "#FFBD2E" }} />
            <div style={{ width: u(12), height: u(12), borderRadius: "50%", backgroundColor: "#27C93F" }} />
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: u(7), marginLeft: u(4) }}>
            <MangoLogo size={u(17)} color="#FFFFFF" />
            <span style={{ fontSize: u(14.5), fontWeight: 600, letterSpacing: "-0.02em", color: "#FFFFFF" }}>
              Mango
            </span>
          </div>
        </div>

        <div style={{ padding: `${u(8)}px ${u(8)}px ${u(4)}px`, flex: 1, display: "flex", flexDirection: "column" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: `${u(4)}px ${u(8)}px ${u(6)}px`,
              fontSize: u(11),
              fontWeight: 600,
              letterSpacing: "0.04em",
              textTransform: "uppercase",
              color: MANGO.fgDim,
            }}
          >
            <span>Agents</span>
            <Plus size={u(13)} color={MANGO.fgMuted} />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: u(2) }}>
            {agents.map((agent) => {
              const isSelected =
                (selectedSession === "launch-video" && agent.id === "launch-video") ||
                (selectedSession === "release-v1" && agent.id === "release-v1") ||
                (selectedSession === "split-workers" && (agent.id === "api-worker" || agent.id === "ui-worker"));
              const indent = agent.depth * u(16);
              return (
                <div
                  key={agent.id}
                  style={{
                    position: "relative",
                    height: u(30),
                    borderRadius: u(7),
                    backgroundColor: isSelected ? MANGO.accent : "transparent",
                    display: "flex",
                    alignItems: "center",
                    gap: u(7),
                    paddingLeft: u(8) + indent,
                    paddingRight: u(8),
                    fontSize: u(12.8),
                    color: isSelected ? "#FFFFFF" : MANGO.fg,
                  }}
                >
                  {agent.depth === 1 ? (
                    <>
                      <div
                        style={{
                          position: "absolute",
                          left: u(14),
                          top: 0,
                          height: "50%",
                          width: u(9),
                          borderLeft: `${u(1)}px solid ${MANGO.borderStrong}`,
                          borderBottom: `${u(1)}px solid ${MANGO.borderStrong}`,
                          borderBottomLeftRadius: u(5),
                        }}
                      />
                      {!agent.isLastChild ? (
                        <div
                          style={{
                            position: "absolute",
                            left: u(14),
                            top: "50%",
                            bottom: -u(2),
                            borderLeft: `${u(1)}px solid ${MANGO.borderStrong}`,
                          }}
                        />
                      ) : null}
                    </>
                  ) : null}
                  {agent.hasChildren ? (
                    <div
                      style={{
                        position: "absolute",
                        left: u(14),
                        top: "78%",
                        bottom: -u(2),
                        borderLeft: `${u(1)}px solid ${MANGO.borderStrong}`,
                      }}
                    />
                  ) : null}
                  <Terminal size={u(13)} color={isSelected ? MANGO.primary : MANGO.fgMuted} strokeWidth={1.9} />
                  <span
                    style={{
                      flex: 1,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      fontWeight: isSelected ? 500 : 400,
                    }}
                  >
                    {agent.name}
                  </span>
                  {agent.place ? (
                    <span
                      style={{
                        fontSize: u(10.5),
                        color: MANGO.fgDim,
                        fontWeight: 500,
                      }}
                    >
                      {agent.place}
                    </span>
                  ) : (
                    <span style={{ fontSize: u(10.5), color: MANGO.fgDim }}>{agent.age}</span>
                  )}
                  <StateIndicator state={agent.state} frame={frame} size={u(14)} />
                </div>
              );
            })}
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: `${u(18)}px ${u(8)}px ${u(6)}px`,
              fontSize: u(11),
              fontWeight: 600,
              letterSpacing: "0.04em",
              textTransform: "uppercase",
              color: MANGO.fgDim,
            }}
          >
            <span>Bots</span>
            <Plus size={u(13)} color={MANGO.fgMuted} />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: u(3) }}>
            {[
              { name: "Shipper", place: "VPS", color: "#ff6a1a", state: (botSubmitted ? "working" : "idle") as AgentState },
              { name: "Reviewer", place: "Mac", color: "#3ddc97", state: "working" as AgentState },
            ].map((bot) => (
              <div
                key={bot.name}
                style={{
                  height: u(32),
                  borderRadius: u(7),
                  display: "flex",
                  alignItems: "center",
                  gap: u(8),
                  padding: `0 ${u(8)}px`,
                  fontSize: u(12.8),
                  backgroundColor: bot.name === "Shipper" && botModalProgress > 0.2 ? "rgba(255,255,255,0.06)" : "transparent",
                }}
              >
                <BotAvatarGraphic color={bot.color} size={u(19)} frame={frame} />
                <span style={{ flex: 1, fontWeight: 450 }}>{bot.name}</span>
                <span style={{ fontSize: u(10.5), color: MANGO.fgDim }}>{bot.place}</span>
                <StateIndicator state={bot.state} frame={frame} size={u(14)} />
              </div>
            ))}
          </div>
        </div>

        <div
          style={{
            borderTop: `${u(1)}px solid ${MANGO.border}`,
            padding: `${u(8)}px ${u(8)}px ${u(10)}px`,
            display: "flex",
            flexDirection: "column",
            gap: u(2),
          }}
        >
          {[
            { icon: Folder, label: "Files" },
            { icon: KeyRound, label: "Vault" },
            { icon: Settings, label: "Settings" },
          ].map(({ icon: Icon, label }) => (
            <div
              key={label}
              style={{
                height: u(27),
                borderRadius: u(6),
                display: "flex",
                alignItems: "center",
                gap: u(8),
                padding: `0 ${u(8)}px`,
                fontSize: u(12.5),
                color: MANGO.fgMuted,
              }}
            >
              <Icon size={u(13.5)} strokeWidth={1.8} />
              <span>{label}</span>
            </div>
          ))}

          <div
            style={{
              marginTop: u(8),
              padding: `${u(8)}px ${u(9)}px`,
              borderRadius: u(8),
              backgroundColor: "rgba(255,255,255,0.035)",
              border: `${u(1)}px solid ${MANGO.border}`,
              display: "flex",
              flexDirection: "column",
              gap: u(6),
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: u(10.5), color: MANGO.fgMuted }}>
              <span>Claude 5h</span>
              <span style={{ color: MANGO.fg, fontWeight: 500 }}>68%</span>
            </div>
            <div style={{ height: u(4), borderRadius: u(3), backgroundColor: "rgba(255,255,255,0.08)", overflow: "hidden" }}>
              <div style={{ width: "68%", height: "100%", borderRadius: u(3), backgroundColor: MANGO.primary }} />
            </div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", paddingTop: u(2), fontSize: u(10.5), color: MANGO.fgDim }}>
              <span style={{ display: "flex", alignItems: "center", gap: u(5) }}>
                <span style={{ width: u(6), height: u(6), borderRadius: "50%", backgroundColor: MANGO.emerald }} />
                VPS · QUIC
              </span>
              <span style={{ display: "flex", alignItems: "center", gap: u(5) }}>
                <span style={{ width: u(6), height: u(6), borderRadius: "50%", backgroundColor: MANGO.emerald }} />
                Mac
              </span>
            </div>
          </div>
        </div>
      </aside>

      <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, position: "relative" }}>
        <div
          style={{
            height: u(42),
            borderBottom: `${u(1)}px solid ${MANGO.border}`,
            padding: `0 ${u(12)}px`,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            backgroundColor: MANGO.bg,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: u(6) }}>
            <div
              style={{
                height: u(28),
                padding: `0 ${u(10)}px`,
                borderRadius: u(7),
                backgroundColor: activeTab === "terminal" ? MANGO.accent : "transparent",
                display: "flex",
                alignItems: "center",
                gap: u(7),
                fontSize: u(12.2),
                fontWeight: 500,
                color: activeTab === "terminal" ? "#FFFFFF" : MANGO.fgMuted,
              }}
            >
              <Terminal size={u(13)} color={MANGO.primary} />
              <span>{activeTitle}</span>
            </div>

            <div
              style={{
                height: u(28),
                padding: `0 ${u(10)}px`,
                borderRadius: u(7),
                backgroundColor: activeTab === "browser" ? MANGO.accent : "rgba(255,255,255,0.03)",
                border: activeTab === "browser" ? `${u(1)}px solid rgba(245,176,65,0.4)` : `${u(1)}px solid ${MANGO.border}`,
                display: "flex",
                alignItems: "center",
                gap: u(7),
                fontSize: u(12.2),
                fontWeight: 500,
                color: activeTab === "browser" ? "#FFFFFF" : MANGO.fgMuted,
              }}
            >
              <Globe size={u(13)} color={activeTab === "browser" ? MANGO.primary : MANGO.fgMuted} />
              <span>Browser · localhost:3000</span>
            </div>

            <div
              style={{
                width: u(26),
                height: u(26),
                borderRadius: u(6),
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: MANGO.fgDim,
              }}
            >
              <Plus size={u(14)} />
            </div>
          </div>

          <div
            style={{
              height: u(28),
              padding: `0 ${u(12)}px`,
              borderRadius: u(14),
              backgroundColor: MANGO.primary,
              color: MANGO.primaryFg,
              display: "flex",
              alignItems: "center",
              gap: u(6),
              fontSize: u(12),
              fontWeight: 600,
              boxShadow: `0 ${u(2)}px ${u(10)}px rgba(245,176,65,0.28)`,
            }}
          >
            <Sparkles size={u(12.5)} strokeWidth={2.2} />
            <span>Ask Shipper</span>
          </div>
        </div>

        <div style={{ flex: 1, display: "flex", minHeight: 0, position: "relative" }}>
          {selectedSession === "split-workers" ? (
            <div style={{ flex: 1, display: "flex", minWidth: 0 }}>
              <div
                style={{
                  flex: 1,
                  padding: `${u(18)}px ${u(20)}px`,
                  fontFamily: mono.fontFamily,
                  fontSize: u(12.2),
                  borderRight: `${u(1)}px solid ${MANGO.border}`,
                  overflow: "hidden",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: u(8), marginBottom: u(12), fontFamily: inter.fontFamily, fontSize: u(12), color: MANGO.fgMuted }}>
                  <StateIndicator state="working" frame={frame} size={u(13)} />
                  <span style={{ color: "#FFFFFF", fontWeight: 500 }}>api-worker</span>
                  <span>· VPS</span>
                </div>
                <TerminalLine prefix="❯" prefixColor={MANGO.primary} text="cargo test -p mango-daemon --locked" />
                <TerminalLine prefix="✓" text="auth::quic_tailscale_identity" dim=" 14ms" />
                <TerminalLine prefix="✓" text="session::pty_reconnect_holder" dim=" 22ms" />
                <TerminalLine prefix="✓" text="bus::deliver_parent_message" dim=" 9ms" />
                <TerminalLine prefix="✓" text="bots::stream_acp_tool_calls" dim=" 31ms" />
                <TerminalLine prefix="●" prefixColor={MANGO.amber} text="18 passed · 0 failed" color={MANGO.emerald} />
              </div>
              <div
                style={{
                  flex: 1,
                  padding: `${u(18)}px ${u(20)}px`,
                  fontFamily: mono.fontFamily,
                  fontSize: u(12.2),
                  overflow: "hidden",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: u(8), marginBottom: u(12), fontFamily: inter.fontFamily, fontSize: u(12), color: MANGO.fgMuted }}>
                  <StateIndicator state="working" frame={frame} size={u(13)} />
                  <span style={{ color: "#FFFFFF", fontWeight: 500 }}>ui-worker</span>
                  <span>· VPS</span>
                </div>
                <TerminalLine prefix="❯" prefixColor={MANGO.primary} text="pnpm --dir apps/desktop check" />
                <TerminalLine prefix="✓" text="tsc --noEmit (0 errors)" dim=" 1.2s" />
                <TerminalLine prefix="✓" text="vitest run (46/46 passing)" dim=" 0.8s" />
                <TerminalLine prefix="✓" text="eslint src/ (clean)" dim=" 0.6s" />
                <TerminalLine prefix="●" prefixColor={MANGO.amber} text="mango send parent 'checks green'" color={MANGO.sky} />
              </div>
            </div>
          ) : (
            <div
              style={{
                flex: 1,
                padding: `${u(20)}px ${u(24)}px`,
                fontFamily: mono.fontFamily,
                fontSize: u(13),
                overflow: "hidden",
                display: "flex",
                flexDirection: "column",
                gap: u(4),
              }}
            >
              {selectedSession === "launch-video" ? (
                <>
                  <TerminalLine prefix="mango" prefixColor={MANGO.primary} text="~/workspace/mango-ade  main" color={MANGO.fgMuted} />
                  <TerminalLine prefix="❯" prefixColor={MANGO.primary} text="mango status working 'Building v1.0 release pipeline'" />
                  <div style={{ height: u(8) }} />
                  <TerminalLine prefix="●" prefixColor={MANGO.amber} text="Connected to Local (Mac) and Host (VPS via Tailscale QUIC)" color={MANGO.fgMuted} />
                  <TerminalLine prefix="✓" text="Session holder attached · 0.4ms key-to-screen latency" />
                  <TerminalLine prefix="✓" text="Spawned child worker release-v1 on VPS" dim="  #48" />
                  <TerminalLine prefix="✓" text="Display server ready on :9222 (1440×900 H.264)" />
                  <div style={{ height: u(8) }} />
                  <TerminalLine prefix="❯" prefixColor={MANGO.primary} text="mango tree --all" />
                  <TerminalLine text="  release-v1      VPS   working   2 workers active" color={MANGO.fg} />
                  <TerminalLine text="  ├─ api-tests    VPS   done      32/32 tests passed" color={MANGO.emerald} />
                  <TerminalLine text="  └─ ios-build    VPS   working   TestFlight archive" color={MANGO.amber} />
                  <TerminalLine text="  auth-refactor   VPS   waiting   needs approval" color={MANGO.sky} />
                  <div style={{ height: u(8) }} />
                  <div style={{ display: "flex", alignItems: "center", gap: u(6) }}>
                    <span style={{ color: MANGO.primary, fontWeight: 600 }}>❯</span>
                    <span style={{ color: MANGO.fgMuted }}>watching agent bus...</span>
                    <span
                      style={{
                        display: "inline-block",
                        width: u(8),
                        height: u(16),
                        backgroundColor: caretOn ? MANGO.primary : "transparent",
                      }}
                    />
                  </div>
                </>
              ) : (
                <>
                  <TerminalLine prefix="vps" prefixColor={MANGO.sky} text="~/mango-ade  feat/v1-release" color={MANGO.fgMuted} />
                  <TerminalLine prefix="❯" prefixColor={MANGO.primary} text="./scripts/check && mango browser :3000" />
                  <div style={{ height: u(8) }} />
                  <TerminalLine prefix="✓" text="cargo fmt --all --check" dim="  0.3s" />
                  <TerminalLine prefix="✓" text="cargo clippy --workspace --locked -D warnings" dim="  4.1s" />
                  <TerminalLine prefix="✓" text="cargo test --workspace (128 passed)" dim="  2.9s" />
                  <TerminalLine prefix="✓" text="pnpm --dir apps/desktop check" dim="  1.8s" />
                  <div style={{ height: u(8) }} />
                  <TerminalLine prefix="●" prefixColor={MANGO.sky} text="Preview server live at http://localhost:3000/releases" color={MANGO.fg} />
                  <TerminalLine prefix="●" prefixColor={MANGO.amber} text="Waiting for visual inspection in Browser tab" color={MANGO.fgMuted} />
                  <div style={{ height: u(8) }} />
                  <div style={{ display: "flex", alignItems: "center", gap: u(6) }}>
                    <span style={{ color: MANGO.primary, fontWeight: 600 }}>❯</span>
                    <span style={{ color: MANGO.fg }}>mango notify 'Ready to inspect'</span>
                    <span
                      style={{
                        display: "inline-block",
                        width: u(8),
                        height: u(16),
                        backgroundColor: caretOn ? MANGO.primary : "transparent",
                      }}
                    />
                  </div>
                </>
              )}
            </div>
          )}

          {browserOpenProgress > 0.01 ? (
            <div
              style={{
                width: drawerW,
                opacity: drawerOpacity,
                borderLeft: `${u(1)}px solid ${MANGO.borderStrong}`,
                backgroundColor: "#1B1B1E",
                overflow: "hidden",
                flexShrink: 0,
                display: "flex",
                flexDirection: "column",
              }}
            >
              <div style={{ width: u(430), padding: u(20), display: "flex", flexDirection: "column", gap: u(16) }}>
                <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between" }}>
                  <div style={{ display: "flex", gap: u(10), alignItems: "center" }}>
                    <div
                      style={{
                        width: u(4),
                        height: u(38),
                        borderRadius: u(2),
                        backgroundColor: controlling ? MANGO.emerald : MANGO.primary,
                      }}
                    />
                    <div>
                      <div style={{ fontSize: u(18), fontWeight: 600, letterSpacing: "-0.02em", color: "#FFFFFF" }}>
                        Preview · localhost:3000
                      </div>
                      <div style={{ fontSize: u(12), color: MANGO.fgMuted, marginTop: u(2) }}>
                        release-v1 · 1440×900 · 60fps H.264
                      </div>
                    </div>
                  </div>
                  <X size={u(16)} color={MANGO.fgDim} />
                </div>

                <div
                  style={{
                    height: u(40),
                    borderRadius: u(20),
                    backgroundColor: controlling
                      ? "rgba(52, 211, 153, 0.16)"
                      : takeControlHover
                        ? MANGO.primaryBright
                        : MANGO.primary,
                    border: controlling ? `${u(1.2)}px solid rgba(52, 211, 153, 0.55)` : "none",
                    color: controlling ? MANGO.emerald : MANGO.primaryFg,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: u(8),
                    fontSize: u(13.5),
                    fontWeight: 600,
                    transform: takeControlHover && !controlling ? "scale(1.015)" : "scale(1)",
                    boxShadow: controlling
                      ? "none"
                      : `0 ${u(6)}px ${u(20)}px rgba(245, 176, 65, 0.28)`,
                  }}
                >
                  {controlling ? (
                    <>
                      <span style={{ width: u(8), height: u(8), borderRadius: "50%", backgroundColor: MANGO.emerald }} />
                      <span>Controlling Display · Esc to release</span>
                    </>
                  ) : (
                    <>
                      <MousePointerClick size={u(15)} strokeWidth={2.2} />
                      <span>Take Control</span>
                    </>
                  )}
                </div>

                <div
                  style={{
                    borderRadius: u(10),
                    border: controlling
                      ? `${u(1.5)}px solid rgba(52, 211, 153, 0.6)`
                      : `${u(1)}px solid ${MANGO.borderStrong}`,
                    backgroundColor: "#111113",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      height: u(28),
                      backgroundColor: "#18181B",
                      borderBottom: `${u(1)}px solid ${MANGO.border}`,
                      padding: `0 ${u(10)}px`,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      fontSize: u(11),
                      color: MANGO.fgMuted,
                    }}
                  >
                    <span style={{ display: "flex", alignItems: "center", gap: u(6) }}>
                      <Globe size={u(11)} color={MANGO.primary} />
                      http://localhost:3000/releases
                    </span>
                    <span style={{ color: MANGO.emerald, fontWeight: 500 }}>200 OK</span>
                  </div>
                  <div style={{ padding: u(14), display: "flex", flexDirection: "column", gap: u(10) }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <div>
                        <div style={{ fontSize: u(13), fontWeight: 600, color: "#FFFFFF" }}>Mango Release v1.0.0</div>
                        <div style={{ fontSize: u(10.5), color: MANGO.fgMuted }}>All 128 workspace checks green</div>
                      </div>
                      <div
                        style={{
                          padding: `${u(4)}px ${u(9)}px`,
                          borderRadius: u(10),
                          backgroundColor: "rgba(52, 211, 153, 0.14)",
                          color: MANGO.emerald,
                          fontSize: u(10.5),
                          fontWeight: 600,
                        }}
                      >
                        Ready
                      </div>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: u(8) }}>
                      {[
                        { label: "Latency", value: "0.4ms" },
                        { label: "Agents", value: "6 live" },
                        { label: "Memory", value: "38 MB" },
                      ].map((metric) => (
                        <div
                          key={metric.label}
                          style={{
                            padding: u(8),
                            borderRadius: u(7),
                            backgroundColor: "#1A1A1E",
                            border: `${u(1)}px solid ${MANGO.border}`,
                          }}
                        >
                          <div style={{ fontSize: u(10), color: MANGO.fgDim }}>{metric.label}</div>
                          <div style={{ fontSize: u(13.5), fontWeight: 600, color: "#FFFFFF", marginTop: u(2) }}>
                            {metric.value}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: u(10), fontSize: u(12.5), color: MANGO.fgMuted }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>Place</span>
                    <span style={{ color: MANGO.fg }}>VPS · Tailscale QUIC</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>Transport</span>
                    <span style={{ color: MANGO.emerald }}>Zero-copy H.264 stream</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>Input mode</span>
                    <span style={{ color: MANGO.fg }}>{controlling ? "Direct pointer & keys" : "View only"}</span>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {botModalProgress > 0.01 ? (
            <div
              style={{
                position: "absolute",
                inset: 0,
                backgroundColor: `rgba(0, 0, 0, ${botModalProgress * 0.36})`,
                display: "flex",
                alignItems: "flex-start",
                justifyContent: "center",
                paddingTop: u(28),
                zIndex: 40,
              }}
            >
              <div
                style={{
                  width: u(500),
                  borderRadius: u(16),
                  backgroundColor: "#1F1F23",
                  border: `${u(1.2)}px solid rgba(255, 255, 255, 0.15)`,
                  boxShadow: `0 ${u(32)}px ${u(80)}px rgba(0, 0, 0, 0.55)`,
                  overflow: "hidden",
                  opacity: modalOpacity,
                  transform: `translateY(${modalY}px) scale(${modalScale})`,
                }}
              >
                <div
                  style={{
                    height: u(48),
                    padding: `0 ${u(16)}px`,
                    borderBottom: `${u(1)}px solid ${MANGO.border}`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <div
                    style={{
                      padding: `${u(5)}px ${u(12)}px`,
                      borderRadius: u(14),
                      backgroundColor: "rgba(255,255,255,0.06)",
                      fontSize: u(12.5),
                      color: MANGO.fgMuted,
                    }}
                  >
                    Cancel
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: u(8) }}>
                    <BotAvatarGraphic color="#ff6a1a" size={u(22)} frame={frame} />
                    <span style={{ fontSize: u(14), fontWeight: 600, color: "#FFFFFF" }}>Shipper</span>
                    <span style={{ fontSize: u(11.5), color: MANGO.fgDim }}>VPS</span>
                  </div>
                  <div
                    style={{
                      padding: `${u(5)}px ${u(14)}px`,
                      borderRadius: u(14),
                      backgroundColor: botSubmitted
                        ? botOpenBtnHover
                          ? MANGO.primaryBright
                          : MANGO.primary
                        : "rgba(245, 176, 65, 0.3)",
                      color: botSubmitted ? MANGO.primaryFg : "rgba(255,255,255,0.5)",
                      fontSize: u(12.5),
                      fontWeight: 600,
                    }}
                  >
                    Open
                  </div>
                </div>

                <div style={{ padding: u(18), display: "flex", flexDirection: "column", gap: u(14) }}>
                  <div
                    style={{
                      borderRadius: u(12),
                      backgroundColor: "#151518",
                      border: `${u(1.2)}px solid ${botTypedChars > 0 ? "rgba(245,176,65,0.5)" : MANGO.borderStrong}`,
                      padding: `${u(12)}px ${u(14)}px`,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: u(10),
                      minHeight: u(46),
                    }}
                  >
                    <div style={{ fontSize: u(13.8), color: botTypedChars > 0 ? "#FFFFFF" : MANGO.fgDim, flex: 1 }}>
                      {botTypedChars > 0 ? (
                        <>
                          {BOT_PROMPT.slice(0, botTypedChars)}
                          {!botSubmitted && caretOn ? (
                            <span
                              style={{
                                display: "inline-block",
                                width: u(2),
                                height: u(15),
                                backgroundColor: MANGO.primary,
                                verticalAlign: "middle",
                                marginLeft: u(2),
                              }}
                            />
                          ) : null}
                        </>
                      ) : (
                        "Describe what your agents should build..."
                      )}
                    </div>
                    <div
                      style={{
                        width: u(28),
                        height: u(28),
                        borderRadius: u(8),
                        backgroundColor: botTypedChars > 10 ? MANGO.primary : "rgba(255,255,255,0.07)",
                        color: botTypedChars > 10 ? MANGO.primaryFg : MANGO.fgDim,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      <Send size={u(13)} strokeWidth={2.2} />
                    </div>
                  </div>

                  <div
                    style={{
                      borderRadius: u(12),
                      backgroundColor: "#17171A",
                      border: `${u(1)}px solid ${MANGO.border}`,
                      padding: u(14),
                      display: "flex",
                      flexDirection: "column",
                      gap: u(10),
                    }}
                  >
                    {!botSubmitted ? (
                      <>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: u(12.5), color: MANGO.fgMuted }}>
                          <span>Target host</span>
                          <span style={{ color: MANGO.fg }}>VPS · Linux (Tailscale)</span>
                        </div>
                        <div style={{ height: u(1), backgroundColor: MANGO.border }} />
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: u(12.5), color: MANGO.fgMuted }}>
                          <span>Provider</span>
                          <span style={{ color: MANGO.fg }}>Claude Code · High effort</span>
                        </div>
                        <div style={{ height: u(1), backgroundColor: MANGO.border }} />
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: u(12.5), color: MANGO.fgMuted }}>
                          <span>Notify on finish</span>
                          <span style={{ color: MANGO.primary }}>Mac + iPhone</span>
                        </div>
                      </>
                    ) : (
                      <>
                        <div style={{ display: "flex", alignItems: "center", gap: u(7), fontSize: u(11.8), color: MANGO.fgMuted }}>
                          <Sparkles size={u(12.5)} color={MANGO.primary} />
                          <span>Coordinating 2 isolated worktrees on VPS</span>
                        </div>

                        {[
                          { label: "mango session new api-worker", status: "running", threshold: 0.15 },
                          { label: "mango session new ui-worker", status: "running", threshold: 0.42 },
                          { label: "dispatch scripts/check", status: "active", threshold: 0.7 },
                        ].map((tool) => {
                          const visible = botStreamProgress >= tool.threshold;
                          return (
                            <div
                              key={tool.label}
                              style={{
                                opacity: visible ? 1 : 0.25,
                                padding: `${u(8)}px ${u(10)}px`,
                                borderRadius: u(8),
                                backgroundColor: "rgba(255,255,255,0.035)",
                                border: `${u(1)}px solid ${MANGO.border}`,
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                fontFamily: mono.fontFamily,
                                fontSize: u(11.5),
                              }}
                            >
                              <span style={{ display: "flex", alignItems: "center", gap: u(7), color: MANGO.fg }}>
                                <Check size={u(13)} color={MANGO.emerald} strokeWidth={2.5} />
                                {tool.label}
                              </span>
                              <span style={{ color: MANGO.emerald, fontFamily: inter.fontFamily, fontSize: u(11) }}>
                                {tool.status}
                              </span>
                            </div>
                          );
                        })}

                        {botStreamProgress >= 0.85 ? (
                          <div style={{ fontSize: u(12.8), color: MANGO.fg, lineHeight: 1.45, paddingTop: u(2) }}>
                            Both workers are live on VPS. I&apos;ll ping your iPhone as soon as checks finish.
                          </div>
                        ) : null}
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <MacCursor
        x={cursor.x}
        y={cursor.y}
        opacity={cursor.opacity}
        clicking={cursor.clicking}
        ripple={cursor.ripple}
      />
    </div>
  );
};