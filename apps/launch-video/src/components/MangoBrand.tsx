import React from "react";
import { u, MANGO } from "../theme";

export const MangoLogo: React.FC<{ size: number; color?: string }> = ({
  size,
  color = "currentColor",
}) => (
  <svg
    aria-hidden="true"
    width={size * (906 / 992)}
    height={size}
    fill={color}
    viewBox="616 528 906 992"
    xmlns="http://www.w3.org/2000/svg"
    style={{ display: "block", flexShrink: 0 }}
  >
    <path
      d="M 987.6 663.4 C 1044.9 659.7 1130.9 690 1180.2 719.1 C 1263.3 768.3 1315 842.2 1338.9 935 C 1366.1 1040.6 1327.3 1151.7 1272.6 1242.2 C 1198 1365.6 1082.5 1472.2 939.8 1507.7 C 921 1512.2 901.9 1515.2 882.7 1516.7 C 804.7 1522.4 629.7 1504 618.5 1401.8 C 613.1 1353 656.9 1336.3 682.4 1305.9 C 729.5 1249.6 731.1 1160.2 712.3 1092 C 702.4 1056.7 695 1023.9 692.6 986.5 C 687 907.4 713.5 829.4 766 770 C 823.9 704.5 900.8 668.4 987.6 663.4 z M 755.9 1041.2 C 745 1005.8 743.5 964.6 748.9 928 C 771 778.3 922.8 690.8 1067.1 727.3 C 1068 727.4 1068.3 727.3 1069 727.8 C 1069 727.9 1069 728.1 1069 728.2 C 1067.8 729.6 1061.6 729 1059.8 729 C 1043.6 729.5 1015.7 736.1 1000.8 741.2 C 907.5 773.5 839.3 854.1 823 951.5 C 819.5 971.6 819.6 990.2 817 1010.1 C 813.1 1040.7 782.9 1056.8 755.9 1041.2 z M 1154.6 675.2 C 1171.7 605.7 1217.5 549.1 1290 534 C 1341.7 523.2 1387.4 538.1 1437.7 546.5 C 1462.1 550.7 1493.8 551.2 1518.3 548.2 C 1492.1 609.1 1449.4 653.7 1387.4 679.7 C 1329.9 703.7 1251.7 697.1 1195.1 672.3 L 1194.4 672 C 1224.8 623.9 1262.7 601.5 1318.5 593.8 L 1324.2 593.8 C 1326.6 592.6 1329.3 593 1332 592.9 L 1329.3 591 L 1319.2 591 C 1250 591.5 1195.7 619.8 1154.6 675.2 z"
      fillRule="evenodd"
    />
  </svg>
);

export const MangoAppIcon: React.FC<{ size: number }> = ({ size }) => (
  <div
    style={{
      width: size,
      height: size,
      borderRadius: size * 0.23,
      background: "linear-gradient(160deg, #18181B 0%, #050506 100%)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      boxShadow: `0 ${size * 0.08}px ${size * 0.24}px rgba(0,0,0,0.2), inset 0 ${Math.max(1, size * 0.015)}px 0 rgba(255,255,255,0.14)`,
      flexShrink: 0,
    }}
  >
    <MangoLogo size={size * 0.62} color="#FFFFFF" />
  </div>
);

export type AgentState = "working" | "waiting" | "unseen" | "done" | "idle";

export const StateIndicator: React.FC<{
  state: AgentState;
  frame: number;
  size?: number;
}> = ({ state, frame, size = u(15) }) => {
  const angle = (frame * 7) % 360;
  return (
    <div
      style={{
        width: size,
        height: size,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      {state === "working" ? (
        <div
          style={{
            width: size * 0.68,
            height: size * 0.68,
            borderRadius: "50%",
            border: `${u(1.6)}px solid ${MANGO.amber}`,
            borderTopColor: "transparent",
            transform: `rotate(${angle}deg)`,
          }}
        />
      ) : (
        <div
          style={{
            width: size * 0.54,
            height: size * 0.54,
            borderRadius: "50%",
            backgroundColor:
              state === "waiting"
                ? MANGO.amber
                : state === "unseen"
                  ? MANGO.sky
                  : "transparent",
            border:
              state === "done"
                ? `${u(1.6)}px solid rgba(52, 211, 153, 0.85)`
                : state === "idle"
                  ? `${u(1.6)}px solid rgba(149, 149, 157, 0.6)`
                  : "none",
          }}
        />
      )}
    </div>
  );
};

export const BotAvatarGraphic: React.FC<{
  color: string;
  size: number;
  frame?: number;
}> = ({ color, size, frame = 0 }) => {
  const blink = frame % 180 > 173;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      style={{ display: "block", flexShrink: 0 }}
    >
      <defs>
        <radialGradient id={`bot-${color.replace("#", "")}`} cx="35%" cy="30%" r="70%">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.45" />
          <stop offset="35%" stopColor={color} stopOpacity="1" />
          <stop offset="100%" stopColor={color} stopOpacity="0.72" />
        </radialGradient>
      </defs>
      <circle cx="20" cy="20" r="18" fill={`url(#bot-${color.replace("#", "")})`} />
      <circle cx="20" cy="20" r="17.5" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
      <ellipse cx="14.5" cy="18.5" rx="2.1" ry={blink ? 0.5 : 2.8} fill="#141416" />
      <ellipse cx="25.5" cy="18.5" rx="2.1" ry={blink ? 0.5 : 2.8} fill="#141416" />
      {!blink && (
        <>
          <circle cx="15.3" cy="17.4" r="0.8" fill="#FFFFFF" />
          <circle cx="26.3" cy="17.4" r="0.8" fill="#FFFFFF" />
        </>
      )}
    </svg>
  );
};

export const MacCursor: React.FC<{
  x: number;
  y: number;
  opacity?: number;
  clicking?: boolean;
  ripple?: number;
}> = ({ x, y, opacity = 1, clicking = false, ripple = 0 }) => {
  if (opacity <= 0.01) return null;
  const cursorScale = clicking ? 0.88 : 1;
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y,
        opacity,
        pointerEvents: "none",
        zIndex: 90,
        transform: `scale(${cursorScale})`,
        transformOrigin: "2px 2px",
      }}
    >
      {ripple > 0 && ripple < 1 && (
        <div
          style={{
            position: "absolute",
            left: -u(14),
            top: -u(14),
            width: u(28),
            height: u(28),
            borderRadius: "50%",
            border: `${u(2)}px solid rgba(245, 176, 65, ${(1 - ripple) * 0.8})`,
            backgroundColor: `rgba(245, 176, 65, ${(1 - ripple) * 0.22})`,
            transform: `scale(${0.4 + ripple * 1.3})`,
          }}
        />
      )}
      <svg
        width={u(24)}
        height={u(28)}
        viewBox="0 0 24 28"
        style={{
          display: "block",
          filter: `drop-shadow(0 ${u(2.5)}px ${u(4)}px rgba(0,0,0,0.35))`,
        }}
      >
        <path
          d="M2.5 2.5 L2.5 22.8 L7.6 17.8 L11.4 25.4 L14.5 23.9 L10.7 16.4 L17.6 16.4 Z"
          fill="#111113"
          stroke="#FFFFFF"
          strokeWidth="1.9"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
};

export const TouchIndicator: React.FC<{
  x: number;
  y: number;
  progress: number;
}> = ({ x, y, progress }) => {
  if (progress <= 0 || progress >= 1) return null;
  const opacity = progress < 0.25 ? progress / 0.25 : 1 - (progress - 0.25) / 0.75;
  const scale = 0.65 + progress * 0.65;
  return (
    <div
      style={{
        position: "absolute",
        left: x - u(22),
        top: y - u(22),
        width: u(44),
        height: u(44),
        borderRadius: "50%",
        backgroundColor: `rgba(255, 255, 255, ${opacity * 0.28})`,
        border: `${u(1.8)}px solid rgba(255, 255, 255, ${opacity * 0.65})`,
        transform: `scale(${scale})`,
        pointerEvents: "none",
        zIndex: 80,
      }}
    />
  );
};