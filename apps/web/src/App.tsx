import { useCallback, useState } from "react"
import { MotionConfig } from "motion/react"
import { CtaSection } from "@/components/sections/cta-section"
import { FaqSection } from "@/components/sections/faq-section"
import { FeatureDisplays } from "@/components/sections/feature-displays"
import { FeatureSecurity } from "@/components/sections/feature-security"
import { FeatureWorkspace } from "@/components/sections/feature-workspace"
import { HeroSection } from "@/components/sections/hero-section"
import { LogoStrip } from "@/components/sections/logo-strip"
import { SiteFooter } from "@/components/sections/site-footer"
import { SiteHeader } from "@/components/sections/site-header"
import type { HeroTabId } from "@/data/homepage"
import { useTheme } from "@/hooks/use-theme"

export function App() {
  const { theme, setTheme } = useTheme()
  const [activeTab, setActiveTab] = useState<HeroTabId>("agents")

  const handleInspectTab = useCallback((tab: HeroTabId) => {
    setActiveTab(tab)
    const demoEl = document.getElementById("workspace-demo")
    if (demoEl) {
      demoEl.scrollIntoView({ behavior: "smooth", block: "center" })
    }
  }, [])

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex min-h-screen flex-col bg-background text-foreground">
        <SiteHeader />
        <main className="flex-1">
          <div className="flex flex-col">
            <HeroSection activeTab={activeTab} onSelectTab={setActiveTab} />
            <LogoStrip />
            <FeatureWorkspace onInspectTab={handleInspectTab} />
            <FeatureDisplays onInspectTab={handleInspectTab} />
            <FeatureSecurity onInspectTab={handleInspectTab} />
            <FaqSection />
            <div className="h-16 sm:h-24" />
            <CtaSection />
          </div>
        </main>
        <SiteFooter theme={theme} onThemeChange={setTheme} />
      </div>
    </MotionConfig>
  )
}
