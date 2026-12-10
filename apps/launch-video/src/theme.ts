import { loadFont as loadInter } from "@remotion/google-fonts/Inter";
import { loadFont as loadJetBrainsMono } from "@remotion/google-fonts/JetBrainsMono";

export const inter = loadInter("normal", {
  weights: ["400", "500", "600", "700"],
  subsets: ["latin"],
});

export const mono = loadJetBrainsMono("normal", {
  weights: ["400", "500"],
  subsets: ["latin"],
});

export const FPS = 30;
export const WIDTH = 1920;
export const HEIGHT = 1080;

export const STUDIO = {
  bg: "#0B0B0D",
  glow: "rgba(255, 122, 26, 0.16)",
  ink: "#F5F5F7",
  inkMuted: "#A1A1A8",
  inkSubtle: "#6E6E76",
  accent: "#FF8A3D",
  line: "rgba(255, 255, 255, 0.1)",
} as const;

export const SPRING_TEXT = { damping: 26, stiffness: 210, mass: 0.9 } as const;
export const SPRING_DEVICE = { damping: 28, stiffness: 120, mass: 1 } as const;

export function easeInOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}
