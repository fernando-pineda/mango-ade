import { loadFont as loadInter } from "@remotion/google-fonts/Inter";
import { loadFont as loadJetBrainsMono } from "@remotion/google-fonts/JetBrainsMono";

export const inter = loadInter("normal", {
  weights: ["400", "500", "600", "700"],
  subsets: ["latin"],
});

export const mono = loadJetBrainsMono("normal", {
  weights: ["400", "500", "600"],
  subsets: ["latin"],
});

export const FPS = 60;
export const WIDTH = 3840;
export const HEIGHT = 2160;
export const TOTAL_FRAMES = 1716;
export const SCALE = 2;

export const u = (px: number): number => px * SCALE;

export const STUDIO = {
  bg: "#F6F5F8",
  outroBg: "#FFFFFF",
  ink: "#1C1C1E",
  inkMuted: "#86868B",
  inkSubtle: "#6E6E73",
} as const;

export const MANGO = {
  bg: "#171719",
  sidebar: "#1D1D20",
  card: "#232327",
  popover: "#252529",
  accent: "#323237",
  border: "rgba(255, 255, 255, 0.09)",
  borderStrong: "rgba(255, 255, 255, 0.14)",
  fg: "#EDEDEF",
  fgMuted: "#95959D",
  fgDim: "#686870",
  primary: "#F5B041",
  primaryBright: "#FBC15E",
  primaryFg: "#1B1B1D",
  amber: "#FBBF24",
  emerald: "#34D399",
  sky: "#38BDF8",
  rose: "#FB7185",
  violet: "#A78BFA",
  mobileBg: "#000000",
  mobileDrawer: "#0A0A0D",
  mobileSheet: "#121216",
} as const;

export const SPRING_TEXT = {
  damping: 26,
  stiffness: 210,
  mass: 0.9,
} as const;

export const SPRING_DEVICE = {
  damping: 28,
  stiffness: 145,
  mass: 1.0,
} as const;

export const SPRING_UI = {
  damping: 28,
  stiffness: 280,
  mass: 0.85,
} as const;

export function easeInOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

export function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

export function progressBetween(frame: number, start: number, end: number): number {
  if (frame <= start) return 0;
  if (frame >= end) return 1;
  return (frame - start) / (end - start);
}