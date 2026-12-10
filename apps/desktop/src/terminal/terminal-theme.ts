import type { ITheme } from "@xterm/xterm"

import { schemeStore, type Scheme } from "@/state/theme"

const DARK: ITheme = {
  background: "#171717",
  foreground: "#e6e6e6",
  cursor: "#fb923c",
  cursorAccent: "#171717",
  selectionBackground: "#fb923c55",
}

const LIGHT: ITheme = {
  background: "#ffffff",
  foreground: "#1f2328",
  cursor: "#ea580c",
  cursorAccent: "#ffffff",
  selectionBackground: "#fdba7466",
  black: "#24292f",
  red: "#cf222e",
  green: "#116329",
  yellow: "#7d4e00",
  blue: "#0969da",
  magenta: "#8250df",
  cyan: "#1b7c83",
  white: "#6e7781",
  brightBlack: "#57606a",
  brightRed: "#a40e26",
  brightGreen: "#1a7f37",
  brightYellow: "#633c01",
  brightBlue: "#218bff",
  brightMagenta: "#a475f9",
  brightCyan: "#3192aa",
  brightWhite: "#8c959f",
}

export function terminalOptions(scheme: Scheme = schemeStore.get()) {
  return scheme === "dark"
    ? { theme: DARK, minimumContrastRatio: 1 }
    : { theme: LIGHT, minimumContrastRatio: 4.5 }
}
