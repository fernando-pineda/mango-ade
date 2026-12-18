import { useCallback, useState } from "react"
import { MotionConfig } from "motion/react"
import { CtaSection } from "@/components/sections/cta-section"
import { FaqSection } from "@/components/sections/faq-section"
import { FeatureCompanion } from "@/components/sections/feature-companion"
import { FeatureAgents, FeatureApps, FeatureBrowser, FeatureDesign, FeatureGenerativeUi, FeatureTasks } from "@/components/sections/feature-sections"
import { HeroSection } from "@/components/sections/hero-section"
import { LogoStrip } from "@/components/sections/logo-strip"
import { MeetMangoSection } from "@/components/sections/meet-mango-section"
import { SiteFooter } from "@/components/sections/site-footer"
import { SiteHeader } from "@/components/sections/site-header"
import { ScreenshotLightbox } from "@/components/ui/device-frames"
import type { HeroTabId, ScreenshotAsset } from "@/data/homepage"
import { useTheme } from "@/hooks/use-theme"

interface LightboxState {
  readonly items: readonly ScreenshotAsset[]
  readonly index: number
}

export function App() {
  const { theme, setTheme } = useTheme()
  const [activeTab, setActiveTab] = useState<HeroTabId>("agents")
  const [lightbox, setLightbox] = useState<LightboxState | null>(null)

  const handleInspectTab = useCallback((tab: HeroTabId) => {
    setActiveTab(tab)
    const demoEl = document.getElementById("workspace-demo")
    if (demoEl) {
      demoEl.scrollIntoView({ behavior: "smooth", block: "center" })
    }
  }, [])

  const handleInspectScreenshots = useCallback(
    (items: readonly ScreenshotAsset[], index = 0) => {
      setLightbox({ items, index })
    },
    [],
  )

  const handleCloseLightbox = useCallback(() => {
    setLightbox(null)
  }, [])

  const handlePrevLightbox = useCallback(() => {
    setLightbox((prev) => {
      if (!prev || prev.items.length <= 1) return prev
      return {
        ...prev,
        index: (prev.index - 1 + prev.items.length) % prev.items.length,
      }
    })
  }, [])

  const handleNextLightbox = useCallback(() => {
    setLightbox((prev) => {
      if (!prev || prev.items.length <= 1) return prev
      return {
        ...prev,
        index: (prev.index + 1) % prev.items.length,
      }
    })
  }, [])

  const activeLightboxAsset = lightbox ? (lightbox.items[lightbox.index] ?? null) : null
  const hasMultipleLightbox = (lightbox?.items.length ?? 0) > 1

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex min-h-screen flex-col bg-background text-foreground">
        <SiteHeader />
        <main className="flex-1">
          <div className="flex flex-col">
            <HeroSection
              activeTab={activeTab}
              onSelectTab={setActiveTab}
              onInspect={handleInspectScreenshots}
            />
            <MeetMangoSection />
            <LogoStrip />
            <FeatureAgents
              onInspectTab={handleInspectTab}
              onInspect={handleInspectScreenshots}
            />
            <FeatureGenerativeUi
              onInspectTab={handleInspectTab}
              onInspect={handleInspectScreenshots}
            />
            <FeatureApps
              onInspectTab={handleInspectTab}
              onInspect={handleInspectScreenshots}
            />
            <FeatureDesign
              onInspectTab={handleInspectTab}
              onInspect={handleInspectScreenshots}
            />
            <FeatureTasks
              onInspectTab={handleInspectTab}
              onInspect={handleInspectScreenshots}
            />
            <FeatureBrowser
              onInspectTab={handleInspectTab}
              onInspect={handleInspectScreenshots}
            />
            <FeatureCompanion
              onInspectTab={handleInspectTab}
              onInspect={handleInspectScreenshots}
            />
            <FaqSection />
            <div className="h-16 sm:h-24" />
            <CtaSection />
          </div>
        </main>
        <SiteFooter theme={theme} onThemeChange={setTheme} />
        <ScreenshotLightbox
          asset={activeLightboxAsset}
          onClose={handleCloseLightbox}
          onPrev={hasMultipleLightbox ? handlePrevLightbox : undefined}
          onNext={hasMultipleLightbox ? handleNextLightbox : undefined}
        />
      </div>
    </MotionConfig>
  )
}
