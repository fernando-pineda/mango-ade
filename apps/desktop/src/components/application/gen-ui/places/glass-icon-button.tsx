"use client";

import { Fragment, type ReactNode } from "react";
import { Focusable } from "react-aria-components";
import { LIQUID_GLASS_RESET, LiquidGlassChip } from "@/components/application/landing/liquid-glass";
import { useThemeMode } from "@/components/application/theme/theme-toggle";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import { cx } from "@/utils/cx";

/**
 * A round map control in the landing page's liquid glass, the material of the
 * nav's chips: the backdrop bends at the rim, with the frost, sheen, rim light
 * and hover lift around it. Figma `glass_expand_button`: 32px, 18px icon.
 *
 * `fill` lays the design's white fill into the glass as its tint, for a
 * control over photos, where the clear glass leaves a dark icon unreadable.
 * Light theme only: the dark theme keeps the shared dark glass.
 *
 * `refract` must be off inside a scaled preview: Chromium misplaces the SVG
 * backdrop filter under an ancestor's scale. Frost, tint and rim remain.
 */
export function GlassIconButton({
  label,
  onPress,
  pressed,
  disabled,
  fill,
  refract = true,
  tooltipPlacement = "bottom",
  className,
  children,
}: {
  label: string;
  onPress: () => void;
  pressed?: boolean;
  /** Dims the icon and ignores presses, as a zoom button at the map's limit. */
  disabled?: boolean;
  /** Light-theme tint opacity, 0 to 1. Omit for the clear landing glass. */
  fill?: number;
  refract?: boolean;
  /** Where the hover and focus tooltip that names the button sits. */
  tooltipPlacement?: "top" | "bottom" | "start" | "end";
  className?: string;
  children: ReactNode;
}) {
  const theme = useThemeMode();
  const tint =
    fill !== undefined && theme === "light"
      ? { tintColor: "#ffffff", tintOpacity: fill, hoverTintOpacity: Math.min(1, fill + 0.12) }
      : {};

  return (
    <LiquidGlassChip radius="full" refract={refract} className={cx("size-8 rounded-full", className)} {...tint}>
      <TooltipTrigger delay={200}>
        <Focusable>
          <button
            type="button"
            aria-label={label}
            aria-pressed={pressed}
            disabled={disabled}
            onClick={onPress}
            // The map would otherwise start a drag under the button.
            onPointerDown={(e) => e.stopPropagation()}
            className={cx(
              LIQUID_GLASS_RESET,
              "flex size-full cursor-pointer items-center justify-center rounded-full text-map-control-foreground outline-none transition-opacity duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-default disabled:opacity-40",
            )}
          >
            {children}
          </button>
        </Focusable>
        <Tooltip size="sm" placement={tooltipPlacement}>
          {label}
        </Tooltip>
      </TooltipTrigger>
    </LiquidGlassChip>
  );
}

/**
 * Map controls that belong together, as the zoom's + and -, in one glass pill:
 * 40px halves split by a full-height hairline, each with its own tooltip.
 */
export function GlassIconButtonGroup({
  label,
  items,
  refract = true,
  tooltipPlacement = "bottom",
  className,
}: {
  /** Names the group for assistive tech, as "Zoom". */
  label: string;
  items: { label: string; onPress: () => void; disabled?: boolean; icon: ReactNode }[];
  refract?: boolean;
  tooltipPlacement?: "top" | "bottom" | "start" | "end";
  className?: string;
}) {
  return (
    <LiquidGlassChip radius="full" refract={refract} className={cx("h-9 rounded-full", className)}>
      <div role="group" aria-label={label} className="relative z-10 flex h-full items-stretch">
        {items.map((item, i) => (
          <Fragment key={item.label}>
            {i > 0 && <span aria-hidden className="w-px shrink-0 bg-map-control-foreground/15" />}
            <TooltipTrigger delay={200}>
              <Focusable>
                <button
                  type="button"
                  aria-label={item.label}
                  disabled={item.disabled}
                  onClick={item.onPress}
                  onPointerDown={(e) => e.stopPropagation()}
                  className={cx(
                    LIQUID_GLASS_RESET,
                    "flex w-10 cursor-pointer items-center justify-center text-map-control-foreground outline-none transition-opacity duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:ring-inset disabled:cursor-default disabled:opacity-40",
                    i === 0 && "rounded-s-full ps-0.5",
                    i === items.length - 1 && "rounded-e-full pe-0.5",
                  )}
                >
                  {item.icon}
                </button>
              </Focusable>
              <Tooltip size="sm" placement={tooltipPlacement}>
                {item.label}
              </Tooltip>
            </TooltipTrigger>
          </Fragment>
        ))}
      </div>
    </LiquidGlassChip>
  );
}
