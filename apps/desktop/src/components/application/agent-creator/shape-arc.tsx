import { useTemplateCopy } from "@/components/foundations/template-copy/template-copy";

import { useId, useMemo, useRef, useState } from "react";
import { useMotionValue, useMotionValueEvent, useReducedMotion, useSpring } from "motion/react";
import { AgentAvatar } from "@/components/application/agent-avatar/agent-avatar";
import { FOLD_SHAPES, type AvatarConfig } from "@/components/application/agent-avatar/model";
import { cx } from "@/utils/cx";
import { useDirection } from "@/components/foundations/direction/direction";

export const wrapShape = (index: number) => ((index % FOLD_SHAPES.length) + FOLD_SHAPES.length) % FOLD_SHAPES.length;
const shapeAt = (index: number) => FOLD_SHAPES[wrapShape(index)] as AvatarConfig["foldShape"];
export function shapeArcPoint(distance: number) {
  const angle = distance * .34;
  return { x: Math.sin(angle) * 210, y: Math.cos(angle) * 210 - 176 };
}
export const SHAPE_ARC_REACH = 2.25;
export function shapeArcOpacity(distance: number) {
  return Math.max(0, Math.min(1, (SHAPE_ARC_REACH - Math.abs(distance)) * 4));
}

function Shape({ config, shape }: { config: AvatarConfig; shape: AvatarConfig["foldShape"] }) {
  const localize = useTemplateCopy();
  const appearance = useMemo(() => ({ ...config, foldShape: shape, face: false, idle: false, motion: 0, lookAt: "center" as const }), [config, shape]);
  return localize(<AgentAvatar config={appearance} size={56} paused label={`${shape} silhouette`} />);
}

/** A manually moved, evenly spaced circular track with an unbounded index. */
export function ShapeArc({ config, onChange }: { config: AvatarConfig; onChange: (shape: AvatarConfig["foldShape"]) => void }) {
  const localize = useTemplateCopy();
  const direction = useDirection();
  const inlineSign = direction === "rtl" ? -1 : 1;
  const id = useId();
  const target = useMotionValue(Math.max(0, FOLD_SHAPES.indexOf(config.foldShape)));
  const spring = useSpring(target, { stiffness: 180, damping: 28 });
  const [position, setPosition] = useState(target.get());
  const reduceMotion = useReducedMotion();
  const drag = useRef<{ x: number; start: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  useMotionValueEvent(spring, "change", setPosition);
  const move = (next: number) => { target.set(next); if (reduceMotion) spring.jump(next); };
  const center = Math.round(position);
  const slots = Array.from({ length: 9 }, (_, i) => center + i - 4);
  const selectedSlot = slots.find(slot => shapeAt(slot) === config.foldShape && shapeArcOpacity(slot - position) > 0);
  return localize(<div role="listbox" aria-label="Avatar shape" aria-activedescendant={selectedSlot === undefined ? undefined : `${id}-${selectedSlot}`} tabIndex={0}
    className="pointer-events-auto relative h-[126px] w-full touch-pan-y select-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring"
    onKeyDown={event => {
      const step = event.key === "ArrowRight" ? inlineSign : event.key === "ArrowLeft" ? -inlineSign : event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (!step && event.key !== "Home" && event.key !== "End") return;
      event.preventDefault();
      const next = step ? Math.round(target.get()) + step : event.key === "Home" ? 0 : FOLD_SHAPES.length - 1;
      move(next); onChange(shapeAt(next));
    }}
    onClickCapture={event => { if (event.detail > 0 && suppressClick.current) { event.preventDefault(); event.stopPropagation(); } }}
    onPointerDown={event => { suppressClick.current = false; drag.current = { x: event.clientX, start: target.get(), moved: false }; }}
    onPointerMove={event => {
      const state = drag.current; if (!state) return;
      if (Math.abs(event.clientX - state.x) > 5) { state.moved = true; suppressClick.current = true; event.currentTarget.setPointerCapture(event.pointerId); move(state.start - (event.clientX - state.x) * inlineSign / 70); }
    }}
    onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); drag.current = null; }}
    onPointerCancel={() => { drag.current = null; }}>
    {slots.map(slot => {
      const shape = shapeAt(slot), point = shapeArcPoint(slot - position), opacity = shapeArcOpacity(slot - position);
      return <div key={slot} className={cx("pointer-events-auto absolute left-1/2 top-[35px] -ml-7 size-14", opacity === 0 && "invisible")} style={{ transform: `translate(${point.x * inlineSign}px, ${point.y}px)`, opacity }}>
        <button type="button" id={`${id}-${slot}`} role="option" aria-selected={config.foldShape === shape} aria-label={`${shape.charAt(0).toUpperCase()}${shape.slice(1)} shape`} tabIndex={-1}
          onClick={() => { if (drag.current?.moved) return; move(slot); onChange(shape); }}
          className={cx("flex size-14 cursor-grab items-center justify-center rounded-2xl outline-none transition-colors hover:bg-background-secondary-default active:cursor-grabbing", config.foldShape === shape && "bg-background-secondary-default ring-1 ring-border-button-default")}>
          <Shape config={config} shape={shape} />
        </button>
      </div>;
    })}
  </div>);
}
