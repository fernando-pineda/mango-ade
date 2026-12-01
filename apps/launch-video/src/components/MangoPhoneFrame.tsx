import React from "react";
import {
  ArrowUp,
  Check,
  Folder,
  KeyRound,
  Layers,
  Plus,
  Settings,
  Terminal,
  Wifi,
} from "lucide-react";
import { interpolate } from "remotion";
import { inter, MANGO, mono, u } from "../theme";
import {
  AgentState,
  BotAvatarGraphic,
  MangoAppIcon,
  MangoLogo,
  StateIndicator,
  TouchIndicator,
} from "./MangoBrand";

export const PHONE_W = u(388);
export const PHONE_H = u(820);

export interface PhoneState {
  frame: number;
  view: "terminal" | "bot";
  sessionName: "release-v1" | "auth-refactor";
  notificationProgress: number;
  drawerProgress: number;
  touchKeysProgress: number;
  touch?: { x: number; y: number; progress: number };
}

const TOUCH_KEYS = ["Esc", "Tab", "Ctrl+C", "↑", "↓", "↵"];

const DRAWER_AGENTS: {
  name: string;
  state: AgentState;
  depth: number;
  isLast?: boolean;
  hasChildren?: boolean;
  selected?: boolean;
}[] = [
  { name: "release-v1", state: "working", depth: 0, hasChildren: true, selected: true },
  { name: "api-worker", state: "done", depth: 1 },
  { name: "ui-worker", state: "working", depth: 1, isLast: true },
  { name: "auth-refactor", state: "waiting", depth: 0 },
];

export const MangoPhoneFrame: React.FC<PhoneState> = ({
  frame,
  view,
  sessionName,
  notificationProgress,
  drawerProgress,
  touchKeysProgress,
  touch,
}) => {
  const notifY = interpolate(notificationProgress, [0, 1], [-u(110), u(4)]);
  const notifOpacity = interpolate(notificationProgress, [0, 0.25], [0, 1], {
    extrapolateRight: "clamp",
  });

  const drawerX = interpolate(drawerProgress, [0, 1], [-u(304), 0]);
  const sheetY = interpolate(touchKeysProgress, [0, 1], [u(120), 0]);
  const sheetOpacity = interpolate(touchKeysProgress, [0, 0.3], [0, 1], {
    extrapolateRight: "clamp",
  });

  const caretOn = Math.floor(frame / 18) % 2 === 0;

  return (
    <div
      style={{
        position: "relative",
        width: PHONE_W,
        height: PHONE_H,
        borderRadius: u(58),
        padding: u(11),
        background: "linear-gradient(145deg, #2B2B30 0%, #141417 50%, #1F1F24 100%)",
        boxShadow: `0 ${u(40)}px ${u(100)}px rgba(0, 0, 0, 0.24), 0 ${u(10)}px ${u(26)}px rgba(0, 0, 0, 0.14), inset 0 0 0 ${u(1.5)}px rgba(255,255,255,0.16)`,
        fontFamily: inter.fontFamily,
      }}
    >
      <div
        style={{
          position: "absolute",
          left: -u(3),
          top: u(170),
          width: u(3),
          height: u(52),
          borderRadius: `${u(2)}px 0 0 ${u(2)}px`,
          backgroundColor: "#2C2C30",
        }}
      />
      <div
        style={{
          position: "absolute",
          left: -u(3),
          top: u(238),
          width: u(3),
          height: u(52),
          borderRadius: `${u(2)}px 0 0 ${u(2)}px`,
          backgroundColor: "#2C2C30",
        }}
      />
      <div
        style={{
          position: "absolute",
          right: -u(3),
          top: u(200),
          width: u(3),
          height: u(76),
          borderRadius: `0 ${u(2)}px ${u(2)}px 0`,
          backgroundColor: "#2C2C30",
        }}
      />

      <div
        style={{
          position: "relative",
          width: "100%",
          height: "100%",
          borderRadius: u(48),
          backgroundColor: MANGO.mobileBg,
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
          color: "#FFFFFF",
        }}
      >
        <div
          style={{
            height: u(52),
            padding: `${u(14)}px ${u(26)}px 0`,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            position: "relative",
            flexShrink: 0,
            zIndex: 50,
          }}
        >
          <span style={{ fontSize: u(14), fontWeight: 600, letterSpacing: "-0.02em" }}>9:41</span>
          <div
            style={{
              position: "absolute",
              left: "50%",
              top: u(11),
              transform: "translateX(-50%)",
              width: u(112),
              height: u(31),
              borderRadius: u(18),
              backgroundColor: "#000000",
              border: `${u(1)}px solid rgba(255,255,255,0.06)`,
            }}
          />
          <div style={{ display: "flex", alignItems: "center", gap: u(6) }}>
            <div style={{ display: "flex", alignItems: "flex-end", gap: u(1.8), height: u(11) }}>
              {[4, 6, 8.5, 11].map((h, i) => (
                <div
                  key={i}
                  style={{ width: u(2.4), height: u(h), borderRadius: u(1), backgroundColor: "#FFFFFF" }}
                />
              ))}
            </div>
            <Wifi size={u(13.5)} strokeWidth={2.2} />
            <div
              style={{
                width: u(23),
                height: u(11.5),
                borderRadius: u(3.5),
                border: `${u(1.2)}px solid rgba(255,255,255,0.45)`,
                padding: u(1.5),
                display: "flex",
                alignItems: "center",
              }}
            >
              <div style={{ width: "85%", height: "100%", borderRadius: u(1.5), backgroundColor: "#FFFFFF" }} />
            </div>
          </div>
        </div>

        {notificationProgress > 0.01 ? (
          <div
            style={{
              position: "absolute",
              left: u(12),
              right: u(12),
              top: u(52),
              transform: `translateY(${notifY}px)`,
              opacity: notifOpacity,
              zIndex: 60,
              borderRadius: u(22),
              backgroundColor: "rgba(28, 28, 33, 0.98)",
              border: `${u(1)}px solid rgba(255, 255, 255, 0.14)`,
              padding: `${u(12)}px ${u(14)}px`,
              boxShadow: `0 ${u(16)}px ${u(36)}px rgba(0,0,0,0.65)`,
              display: "flex",
              alignItems: "center",
              gap: u(11),
            }}
          >
            <MangoAppIcon size={u(36)} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: u(13), fontWeight: 600, color: "#FFFFFF" }}>Mango needs you</span>
                <span style={{ fontSize: u(11), color: "rgba(255,255,255,0.45)" }}>now</span>
              </div>
              <div
                style={{
                  fontSize: u(12),
                  color: "rgba(255,255,255,0.78)",
                  marginTop: u(2),
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                auth-refactor · 14 checks passed, ready
              </div>
            </div>
          </div>
        ) : null}

        <div
          style={{
            height: u(50),
            borderBottom: `${u(1)}px solid rgba(255,255,255,0.09)`,
            padding: `0 ${u(12)}px`,
            display: "flex",
            alignItems: "center",
            gap: u(10),
            flexShrink: 0,
          }}
        >
          <div
            style={{
              width: u(34),
              height: u(34),
              borderRadius: u(10),
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "rgba(255,255,255,0.85)",
            }}
          >
            <Layers size={u(18)} strokeWidth={1.9} />
          </div>
          {view === "bot" ? (
            <BotAvatarGraphic color="#ff6a1a" size={u(28)} frame={frame} />
          ) : null}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: u(15), fontWeight: 600, letterSpacing: "-0.02em", color: "#FFFFFF" }}>
              {view === "bot" ? "Shipper" : sessionName}
            </div>
            <div style={{ fontSize: u(11), color: "rgba(255,255,255,0.5)" }}>
              {view === "bot" ? "VPS · Claude Code" : "VPS · Tailscale QUIC"}
            </div>
          </div>
          <StateIndicator state={view === "bot" ? "working" : sessionName === "auth-refactor" ? "waiting" : "working"} frame={frame} size={u(16)} />
        </div>

        {view === "terminal" ? (
          <div
            style={{
              flex: 1,
              padding: `${u(14)}px ${u(14)}px`,
              fontFamily: mono.fontFamily,
              fontSize: u(11.4),
              lineHeight: 1.68,
              color: MANGO.fg,
              overflow: "hidden",
              display: "flex",
              flexDirection: "column",
              gap: u(3),
            }}
          >
            {sessionName === "release-v1" ? (
              <>
                <div style={{ color: MANGO.fgDim }}>vps ~/mango-ade (v1.0.0)</div>
                <div>
                  <span style={{ color: MANGO.primary }}>❯ </span>
                  <span>cargo test --workspace</span>
                </div>
                <div style={{ color: MANGO.emerald }}>✓ 128 passed · 0 failed (2.9s)</div>
                <div style={{ color: MANGO.emerald }}>✓ apps/desktop build clean</div>
                <div style={{ color: MANGO.emerald }}>✓ iOS TestFlight Build 2 ready</div>
                <div style={{ height: u(8) }} />
                <div>
                  <span style={{ color: MANGO.primary }}>❯ </span>
                  <span>mango tree --host</span>
                </div>
                <div style={{ color: MANGO.fgMuted }}>  ├─ api-worker   done</div>
                <div style={{ color: MANGO.amber }}>  └─ ui-worker    working</div>
                <div style={{ height: u(6) }} />
                <div style={{ display: "flex", alignItems: "center", gap: u(4) }}>
                  <span style={{ color: MANGO.primary }}>❯</span>
                  <span style={{ color: MANGO.fgMuted }}>streaming pty...</span>
                  <span
                    style={{
                      display: "inline-block",
                      width: u(6.5),
                      height: u(13),
                      backgroundColor: caretOn ? MANGO.primary : "transparent",
                    }}
                  />
                </div>
              </>
            ) : (
              <>
                <div style={{ color: MANGO.fgDim }}>vps ~/mango-ade (feat/auth)</div>
                <div>
                  <span style={{ color: MANGO.primary }}>❯ </span>
                  <span>git diff --stat main</span>
                </div>
                <div style={{ color: MANGO.fgMuted }}> crates/mango-transport/src/quic.rs | 48 +++</div>
                <div style={{ color: MANGO.fgMuted }}> crates/mango-daemon/src/auth.rs    | 22 ++</div>
                <div style={{ height: u(6) }} />
                <div style={{ color: MANGO.emerald }}>✓ 14/14 integration checks passed</div>
                <div style={{ color: MANGO.amber }}>● Waiting: open PR to develop? [Y/n]</div>
                <div style={{ display: "flex", alignItems: "center", gap: u(4), marginTop: u(4) }}>
                  <span style={{ color: MANGO.primary }}>❯</span>
                  <span
                    style={{
                      display: "inline-block",
                      width: u(6.5),
                      height: u(13),
                      backgroundColor: caretOn ? MANGO.primary : "transparent",
                    }}
                  />
                </div>
              </>
            )}
          </div>
        ) : (
          /* Mobile Bot Chat (mobile-bot-view.tsx shadcn AI Elements style) */
          <div
            style={{
              flex: 1,
              padding: `${u(16)}px ${u(14)}px`,
              display: "flex",
              flexDirection: "column",
              gap: u(14),
              overflow: "hidden",
            }}
          >
            <div style={{ alignSelf: "flex-end", maxWidth: "84%" }}>
              <div
                style={{
                  padding: `${u(10)}px ${u(14)}px`,
                  borderRadius: `${u(18)}px ${u(18)}px ${u(5)}px ${u(18)}px`,
                  backgroundColor: "rgba(255,255,255,0.12)",
                  fontSize: u(13),
                  lineHeight: 1.4,
                  color: "#FFFFFF",
                }}
              >
                Status on the VPS release workers?
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: u(8), maxWidth: "94%" }}>
              <div style={{ fontSize: u(13), lineHeight: 1.48, color: "rgba(255,255,255,0.92)" }}>
                Both workers finished cleanly on VPS. Ready for your review:
              </div>
              {[
                { name: "api-worker", detail: "18/18 checks passed" },
                { name: "ui-worker", detail: "bundle verified" },
              ].map((item) => (
                <div
                  key={item.name}
                  style={{
                    padding: `${u(9)}px ${u(11)}px`,
                    borderRadius: u(12),
                    backgroundColor: "#111115",
                    border: `${u(1)}px solid rgba(255,255,255,0.1)`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    fontSize: u(12),
                  }}
                >
                  <span style={{ display: "flex", alignItems: "center", gap: u(7), fontWeight: 500 }}>
                    <Check size={u(13)} color={MANGO.emerald} strokeWidth={2.4} />
                    {item.name}
                  </span>
                  <span style={{ color: MANGO.emerald, fontSize: u(11) }}>{item.detail}</span>
                </div>
              ))}
              <div style={{ fontSize: u(12.5), lineHeight: 1.45, color: "rgba(255,255,255,0.68)" }}>
                Tap any session in the drawer to inspect its live terminal.
              </div>
              <div
                style={{
                  marginTop: u(4),
                  alignSelf: "flex-start",
                  padding: `${u(7)}px ${u(13)}px`,
                  borderRadius: u(14),
                  backgroundColor: "rgba(245, 176, 65, 0.14)",
                  border: `${u(1)}px solid rgba(245, 176, 65, 0.42)`,
                  color: MANGO.primary,
                  fontSize: u(11.8),
                  fontWeight: 500,
                }}
              >
                Open release-v1 terminal →
              </div>
            </div>
          </div>
        )}

        {touchKeysProgress > 0.01 ? (
          <div
            style={{
              padding: `0 ${u(12)}px ${u(8)}px`,
              transform: `translateY(${sheetY}px)`,
              opacity: sheetOpacity,
              zIndex: 15,
            }}
          >
            <div
              style={{
                borderRadius: u(18),
                backgroundColor: MANGO.mobileSheet,
                border: `${u(1)}px solid rgba(255,255,255,0.12)`,
                padding: u(12),
                boxShadow: `0 ${u(12)}px ${u(32)}px rgba(0,0,0,0.7)`,
              }}
            >
              <div
                style={{
                  fontSize: u(10),
                  fontWeight: 600,
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  color: "rgba(255,255,255,0.45)",
                  marginBottom: u(8),
                }}
              >
                Terminal keys
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: u(5) }}>
                {TOUCH_KEYS.map((keyLabel) => (
                  <div
                    key={keyLabel}
                    style={{
                      height: u(34),
                      borderRadius: u(9),
                      backgroundColor: keyLabel === "Ctrl+C" ? "rgba(245,176,65,0.16)" : "rgba(255,255,255,0.06)",
                      border:
                        keyLabel === "Ctrl+C"
                          ? `${u(1)}px solid rgba(245,176,65,0.45)`
                          : `${u(1)}px solid rgba(255,255,255,0.09)`,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: u(10.5),
                      fontWeight: 500,
                      color: keyLabel === "Ctrl+C" ? MANGO.primary : "rgba(255,255,255,0.92)",
                    }}
                  >
                    {keyLabel}
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : null}

        <div
          style={{
            padding: `${u(6)}px ${u(12)}px ${u(26)}px`,
            display: "flex",
            alignItems: "center",
            gap: u(8),
            backgroundColor: MANGO.mobileBg,
            flexShrink: 0,
          }}
        >
          <div
            style={{
              width: u(36),
              height: u(36),
              borderRadius: "50%",
              backgroundColor: touchKeysProgress > 0.3 ? MANGO.primary : "rgba(255,255,255,0.09)",
              color: touchKeysProgress > 0.3 ? MANGO.primaryFg : "#FFFFFF",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Plus size={u(17)} strokeWidth={2.2} />
          </div>
          <div
            style={{
              flex: 1,
              height: u(38),
              borderRadius: u(20),
              backgroundColor: "#141418",
              border: `${u(1)}px solid rgba(255,255,255,0.1)`,
              padding: `0 ${u(14)}px`,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: u(13),
              color: "rgba(255,255,255,0.42)",
            }}
          >
            <span>{view === "bot" ? "Message Shipper" : `Message ${sessionName}`}</span>
            <div
              style={{
                width: u(26),
                height: u(26),
                borderRadius: "50%",
                backgroundColor: "rgba(255,255,255,0.14)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#FFFFFF",
              }}
            >
              <ArrowUp size={u(14)} strokeWidth={2.4} />
            </div>
          </div>
        </div>

        <div
          style={{
            position: "absolute",
            bottom: u(8),
            left: "50%",
            transform: "translateX(-50%)",
            width: u(126),
            height: u(4.5),
            borderRadius: u(3),
            backgroundColor: "rgba(255,255,255,0.35)",
            zIndex: 45,
          }}
        />

        {drawerProgress > 0.01 ? (
          <div style={{ position: "absolute", inset: 0, zIndex: 35 }}>
            <div
              style={{
                position: "absolute",
                inset: 0,
                backgroundColor: `rgba(0,0,0,${drawerProgress * 0.6})`,
              }}
            />
            <div
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: 0,
                width: u(298),
                backgroundColor: MANGO.mobileDrawer,
                borderRight: `${u(1)}px solid rgba(255,255,255,0.1)`,
                transform: `translateX(${drawerX}px)`,
                padding: `${u(58)}px ${u(14)}px ${u(26)}px`,
                display: "flex",
                flexDirection: "column",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: `0 ${u(6)}px ${u(16)}px` }}>
                <div style={{ display: "flex", alignItems: "center", gap: u(8) }}>
                  <MangoLogo size={u(20)} color="#FFFFFF" />
                  <span style={{ fontSize: u(17), fontWeight: 600, letterSpacing: "-0.02em" }}>Mango</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: u(6), fontSize: u(11), color: MANGO.emerald }}>
                  <span style={{ width: u(7), height: u(7), borderRadius: "50%", backgroundColor: MANGO.emerald }} />
                  VPS
                </div>
              </div>

              <div style={{ fontSize: u(10.5), fontWeight: 600, letterSpacing: "0.05em", textTransform: "uppercase", color: "rgba(255,255,255,0.4)", padding: `${u(4)}px ${u(8)}px ${u(8)}px` }}>
                Agents
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: u(3) }}>
                {DRAWER_AGENTS.map((a) => (
                  <div
                    key={a.name}
                    style={{
                      position: "relative",
                      height: u(38),
                      borderRadius: u(11),
                      backgroundColor: a.selected ? "rgba(255,255,255,0.1)" : "transparent",
                      display: "flex",
                      alignItems: "center",
                      gap: u(9),
                      paddingLeft: u(10) + a.depth * u(16),
                      paddingRight: u(10),
                      fontSize: u(13.5),
                      color: a.selected ? "#FFFFFF" : "rgba(255,255,255,0.88)",
                    }}
                  >
                    {a.depth === 1 ? (
                      <>
                        <div
                          style={{
                            position: "absolute",
                            left: u(16),
                            top: 0,
                            height: "50%",
                            width: u(9),
                            borderLeft: `${u(1)}px solid rgba(255,255,255,0.16)`,
                            borderBottom: `${u(1)}px solid rgba(255,255,255,0.16)`,
                            borderBottomLeftRadius: u(5),
                          }}
                        />
                        {!a.isLast ? (
                          <div
                            style={{
                              position: "absolute",
                              left: u(16),
                              top: "50%",
                              bottom: -u(3),
                              borderLeft: `${u(1)}px solid rgba(255,255,255,0.16)`,
                            }}
                          />
                        ) : null}
                      </>
                    ) : null}
                    <Terminal size={u(14)} color={a.selected ? MANGO.primary : "rgba(255,255,255,0.55)"} />
                    <span style={{ flex: 1 }}>{a.name}</span>
                    <StateIndicator state={a.state} frame={frame} size={u(14)} />
                  </div>
                ))}
              </div>

              <div style={{ fontSize: u(10.5), fontWeight: 600, letterSpacing: "0.05em", textTransform: "uppercase", color: "rgba(255,255,255,0.4)", padding: `${u(18)}px ${u(8)}px ${u(8)}px` }}>
                Bots
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: u(4) }}>
                {[
                  { name: "Shipper", color: "#ff6a1a", state: "working" as AgentState },
                  { name: "Reviewer", color: "#3ddc97", state: "idle" as AgentState },
                ].map((b) => (
                  <div
                    key={b.name}
                    style={{
                      height: u(38),
                      borderRadius: u(11),
                      display: "flex",
                      alignItems: "center",
                      gap: u(10),
                      padding: `0 ${u(10)}px`,
                      fontSize: u(13.5),
                    }}
                  >
                    <BotAvatarGraphic color={b.color} size={u(21)} frame={frame} />
                    <span style={{ flex: 1 }}>{b.name}</span>
                    <StateIndicator state={b.state} frame={frame} size={u(14)} />
                  </div>
                ))}
              </div>

              <div style={{ flex: 1 }} />

              <div
                style={{
                  borderTop: `${u(1)}px solid rgba(255,255,255,0.08)`,
                  paddingTop: u(10),
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr 1fr",
                  gap: u(6),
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
                      height: u(36),
                      borderRadius: u(10),
                      backgroundColor: "rgba(255,255,255,0.05)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: u(5),
                      fontSize: u(11.5),
                      color: "rgba(255,255,255,0.8)",
                    }}
                  >
                    <Icon size={u(13)} />
                    <span>{label}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : null}

        {touch ? <TouchIndicator x={touch.x} y={touch.y} progress={touch.progress} /> : null}
      </div>
    </div>
  );
};