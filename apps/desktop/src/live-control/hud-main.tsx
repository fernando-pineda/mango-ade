import { MotionConfig } from "motion/react"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "@/index.css"
import { startTheme } from "@/state/theme"

import { LiveControlHud } from "./hud"

startTheme()

const root = document.getElementById("root")
if (!root) throw new Error("hud.html has no #root")

createRoot(root).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <LiveControlHud />
    </MotionConfig>
  </StrictMode>,
)
