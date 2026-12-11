"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ToggleButton, ToggleButtonGroup } from "react-aria-components";
import { cx } from "@/utils/cx";
import { LONDON_WEEK, type WeatherForecast, type WeatherHour } from "./weather-data";
import { WeatherIcon, type WeatherCondition } from "./weather-icons";
import { WeatherSky, type WeatherSkyCondition } from "./weather-sky";

/**
 * Figma source: Board UI → weather gen UI, layout 1 (5366:16390).
 *
 * The answer card for a weather question: now, the week ahead and today's
 * timeline, over a live sky drawn for the weather (see WeatherSky). The
 * glass, the white and the shadows are the design's own values: the card
 * always sits on a sky, whatever the page's theme.
 *
 * Give it another forecast and it moves there: the new sky fades in over the
 * old as its own clouds gather, the figures blur across, and the chart line
 * bends to the new readings.
 */

const CARD_WIDTH = 522;

/** White text over the sky, lifted by two soft shadows. */
const TEXT_SHADOW = "[text-shadow:0_1px_1px_rgb(0_0_0/0.21),0_4px_4px_rgb(0_0_0/0.08)]";
/** The same lift for groups with degree rings, which text-shadow can't reach. */
const DROP_SHADOW = "[filter:drop-shadow(0_1px_0.5px_rgb(0_0_0/0.21))_drop-shadow(0_4px_2px_rgb(0_0_0/0.08))]";
/** Frosted glass over the sky: the day tiles and the chart tabs. */
const GLASS = "bg-white/16 backdrop-blur-[7.5px]";

/**
 * The glass's edge, as the design strokes it: 0.5px inside, white at 50% on
 * the top left, gone by the middle, back to 30% on the bottom right. Figma
 * lays the gradient over the box's own proportions, so its angle on screen
 * follows the shape: 139.6deg on a day tile, 175.2deg on the chart tabs.
 */
function GlassEdge({ angle }: { angle: number }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 rounded-[inherit] p-[0.5px] [mask:linear-gradient(#000_0_0)_content-box_exclude,linear-gradient(#000_0_0)]"
      style={{
        background: `linear-gradient(${angle}deg, rgb(255 255 255 / 0.5) 2.4%, rgb(255 255 255 / 0) 46.2%, rgb(255 255 255 / 0.3) 101.8%)`,
      }}
    />
  );
}

const CONDITION_LABEL: Record<WeatherCondition, string> = {
  sunny: "Sunny",
  "partly-cloudy": "Partly cloudy",
  cloudy: "Cloudy",
  rain: "Rain",
  storm: "Thunderstorms",
  snow: "Snow",
  fog: "Fog",
};

/** Each sky's colours in CSS, shown until it draws or where WebGL can't. */
const FALLBACK: Record<WeatherSkyCondition, string> = {
  sunny: "bg-[linear-gradient(180deg,#1f4e82,#2363a0_55%,#2e6ea6)]",
  cloudy: "bg-[linear-gradient(180deg,#4b5a6e,#6d7b8e)]",
  rain: "bg-[linear-gradient(180deg,#3a4452,#58636f)]",
  snow: "bg-[linear-gradient(180deg,#56657a,#7a8698)]",
  storm: "bg-[linear-gradient(180deg,#1c222c,#343c48)]",
  fog: "bg-[linear-gradient(180deg,#56616e,#737d89)]",
};

/** How long a new sky takes to come in over the one before it, in seconds. */
const SKY_FADE = 1.8;
/** How long the figures take to blur across to a new forecast. */
const SWAP = { duration: 0.6, ease: [0.25, 0.1, 0.25, 1] as const };

/**
 * One piece of the card that changes with the forecast. A new `id` blurs the
 * old content out while the new blurs in over it, so the piece is positioned
 * by its own `className` and both sit in the same place. The first render
 * shows at once.
 */
function Swap({ id, className, children }: { id: string; className?: string; children: ReactNode }) {
  const reduceMotion = useReducedMotion();
  const transition = reduceMotion ? { duration: 0 } : SWAP;
  return (
    <AnimatePresence initial={false}>
      <motion.div
        key={id}
        initial={{ opacity: 0, filter: "blur(4px)" }}
        animate={{ opacity: 1, filter: "blur(0px)", transitionEnd: { filter: "none" } }}
        exit={{ opacity: 0, filter: "blur(4px)" }}
        transition={transition}
        className={className}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}

/** A sky in the card's stack. A new one comes in on top; the ones under it go once it is in. */
interface SkyLayer {
  key: number;
  condition: WeatherSkyCondition;
  /** Fades in over the one before it. One that took its place at once draws as the card shows. */
  fades: boolean;
}

/** The design's degree sign: a ring, 4px beside small figures, 10px beside the big one. */
function Degree({ large = false, className }: { large?: boolean; className?: string }) {
  const size = large ? 10 : 4;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} fill="none" aria-hidden className={cx("block shrink-0", className)}>
      <circle cx={size / 2} cy={size / 2} r={large ? 3.75 : 1.5} stroke="white" strokeWidth={large ? 2.5 : 1} />
    </svg>
  );
}

/** A figure with its degree ring, read out as "22°". */
function Temp({ value, className }: { value: number; className?: string }) {
  return (
    <span className={cx("inline-flex items-start", className)}>
      {value}
      <span className="sr-only">°</span>
      <Degree className="mt-[3px] ml-px" />
    </span>
  );
}

/* ---------------------------------------------------------------- chart */

type Metric = "temperature" | "precipitation" | "wind";

const METRICS: { id: Metric; label: string }[] = [
  { id: "temperature", label: "Temperature" },
  { id: "precipitation", label: "Precipitation" },
  { id: "wind", label: "Wind" },
];

/** Five even steps that hold the readings, as the design's 14° to 24°. */
function scaleFor(metric: Metric, values: number[]) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (metric === "precipitation") return { lo: 0, step: 20 };
  if (metric === "wind") {
    const step = max <= 10 ? 2 : max <= 20 ? 4 : max <= 40 ? 8 : 20;
    return { lo: 0, step };
  }
  const span = max - min;
  const step = span <= 8 ? 2 : span <= 18 ? 4 : 10;
  let lo = Math.floor(((min + max) / 2 - 2.5 * step) / step) * step;
  if (max > lo + 5 * step) lo += step;
  return { lo, step };
}

/**
 * The readings joined by straight runs, each corner rounded on a 50px
 * radius, as the design draws it. Corners are cubic curves rather than arcs,
 * so a line can morph into another metric's without a jump.
 */
function curve(points: [number, number][], radius = 50) {
  let d = `M${points[0]![0]},${points[0]![1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i - 1]!;
    const [x, y] = points[i]!;
    const [nx, ny] = points[i + 1]!;
    const inLen = Math.hypot(x - px, y - py);
    const outLen = Math.hypot(nx - x, ny - y);
    const ux = (x - px) / inLen;
    const uy = (y - py) / inLen;
    const vx = (nx - x) / outLen;
    const vy = (ny - y) / outLen;
    // How far the line turns here, and how far back the rounding starts.
    const turn = Math.acos(Math.max(-1, Math.min(1, ux * vx + uy * vy)));
    const t = Math.min(radius * Math.tan(turn / 2), inLen / 2, outLen / 2);
    const k = turn < 1e-4 ? 0 : (4 / 3) * Math.tan(turn / 4) * (t / Math.tan(turn / 2));
    d += `L${x - ux * t},${y - uy * t}`;
    d += `C${x - ux * (t - k)},${y - uy * (t - k)},${x + vx * (t - k)},${y + vy * (t - k)},${x + vx * t},${y + vy * t}`;
  }
  const [lx, ly] = points[points.length - 1]!;
  return `${d}L${lx},${ly}`;
}

const pad = (hour: number) => String(hour % 24).padStart(2, "0");

/**
 * Today's timeline, in the design's coordinates from the card's left edge:
 * the plot runs from 39px to 18px short of the right edge, 80px tall, a grid
 * line every 16px, a tick every three hours.
 */
function Chart({ hours, metric, width }: { hours: WeatherHour[]; metric: Metric; width: number }) {
  const reduceMotion = useReducedMotion();
  const gradient = `weather-area-${useId()}`;
  const values = hours.map((h) => h[metric]);
  const { lo, step } = scaleFor(metric, values);
  const hi = lo + 5 * step;
  const left = 39.5;
  const span = width - 58;
  const x = (hour: number) => left + (hour / 24) * span;
  const y = (value: number) => 8 + ((hi - value) / (hi - lo)) * 80;
  const line = curve(hours.map((h) => [x(h.hour), y(h[metric])]));
  const area = `${line}L${x(hours[hours.length - 1]!.hour)},87.5L${x(hours[0]!.hour)},87.5Z`;
  const transition = { duration: reduceMotion ? 0 : 0.5, ease: [0.32, 0.72, 0, 1] as const };

  return (
    <div className="pointer-events-none absolute inset-x-0 top-[273px] h-[104px]">
      <svg width={width} height={104} className="absolute inset-0 overflow-visible" aria-hidden>
        <defs>
          <linearGradient id={gradient} x1="0" y1="0.067" x2="0" y2="1">
            <stop stopColor="white" stopOpacity="0.21" />
            <stop offset="1" stopColor="white" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <line
            key={i}
            x1={39}
            x2={width - 18}
            y1={8 + i * 16}
            y2={8 + i * 16}
            stroke="white"
            strokeOpacity={0.32}
            strokeDasharray="2 2"
            strokeDashoffset={1}
          />
        ))}
        {Array.from({ length: 9 }, (_, i) => (
          <line key={i} x1={x(i * 3)} x2={x(i * 3)} y1={92} y2={100.5} stroke="white" strokeOpacity={0.3} />
        ))}
        <motion.path initial={false} animate={{ d: area }} transition={transition} fill={`url(#${gradient})`} />
        <motion.path initial={false} animate={{ d: line }} transition={transition} stroke="white" strokeWidth={1.5} fill="none" />
      </svg>
      <Swap id={`${metric}:${lo}:${step}`} className="absolute inset-0">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <span
            key={i}
            className="absolute right-[calc(100%-29px)] flex items-start text-[10px] leading-[15px] font-medium tracking-[0.2px] whitespace-nowrap text-white"
            style={{ top: i * 16 }}
          >
            {hi - i * step}
            {metric === "temperature" && <Degree className="absolute top-1 -right-[5px]" />}
          </span>
        ))}
      </Swap>
      {Array.from({ length: 8 }, (_, i) => (
        <span
          key={i}
          className="absolute top-[88px] text-[9px] leading-[15px] font-medium tracking-[0.2px] text-white opacity-50"
          style={{ left: x(i * 3) + 2.5 }}
        >
          {pad(i * 3)}
        </span>
      ))}
    </div>
  );
}

/** What the chart says, for people who can't see it. */
function describe(hours: WeatherHour[], metric: Metric) {
  const unit = metric === "temperature" ? "°" : metric === "precipitation" ? "%" : " km/h";
  const name = METRICS.find((m) => m.id === metric)?.label.toLowerCase();
  const top = hours.reduce((a, b) => (b[metric] > a[metric] ? b : a));
  const bottom = hours.reduce((a, b) => (b[metric] < a[metric] ? b : a));
  return `Today's ${name}: highest ${Math.round(top[metric])}${unit} at ${pad(top.hour)}:00, lowest ${Math.round(bottom[metric])}${unit} at ${pad(bottom.hour)}:00.`;
}

/* ----------------------------------------------------------------- card */

export interface GenUiWeatherProps {
  forecast?: WeatherForecast;
  /** The sky drawn behind the card; the forecast's own by default. */
  sky?: WeatherSkyCondition;
  /** Holds the reveal while false; the sky starts drawing behind it, ready to show. */
  show?: boolean;
  className?: string;
}

export function GenUiWeather({ forecast = LONDON_WEEK, sky: skyProp, show = true, className }: GenUiWeatherProps) {
  const reduceMotion = useReducedMotion();
  const cardRef = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(CARD_WIDTH);
  const [metric, setMetric] = useState<Metric>("temperature");
  const pill = useId();
  const f = forecast;
  const sky = skyProp ?? f.sky;
  // Which forecast the figures show: a new one blurs them across.
  const shown = `${f.place}|${f.time}|${f.temperature}`;

  // The skies drawn, oldest first. A new sky on a card already showing comes
  // in over the last; hidden, or for people who prefer reduced motion, it
  // takes the old one's place at once.
  const [skies, setSkies] = useState<SkyLayer[]>(() => [{ key: 0, condition: sky, fades: false }]);
  const top = skies[skies.length - 1]!;
  if (top.condition !== sky) {
    const fades = show && !reduceMotion;
    const next = { key: top.key + 1, condition: sky, fades };
    setSkies(fades ? [...skies, next] : [next]);
  }

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.offsetWidth || CARD_WIDTH));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const summary = useMemo(() => describe(f.hours, metric), [f.hours, metric]);
  // The design's sun sits in the gap between the text blocks. A narrow card
  // has no gap there, so the sun moves right of the time, under the stats.
  const narrow = width < 432;
  const sun: [number, number] = narrow ? [(width - 40) / width, 0.28] : [0.58, 0.17];

  return (
    <motion.section
      ref={cardRef}
      aria-label={`Weather in ${f.place}`}
      initial={false}
      animate={
        show
          ? { opacity: 1, filter: "blur(0px)", y: 0, transitionEnd: { filter: "none" } }
          : { opacity: 0, filter: "blur(6px)", y: reduceMotion ? 0 : 8 }
      }
      transition={{ duration: reduceMotion ? 0.2 : 0.45, ease: [0.25, 0.1, 0.25, 1] }}
      className={cx(
        // The gradient stands in for the sky until it draws, or where WebGL can't.
        "@container relative h-[400px] w-full max-w-[522px] overflow-hidden rounded-3xl text-white",
        FALLBACK[sky],
        !show && "pointer-events-none",
        className,
      )}
    >
      {/* Every sky in the same wrapper, so the one that came in carries on
          drawing when those under it go. */}
      {skies.map((layer) => (
        <motion.div
          key={layer.key}
          className="absolute inset-0"
          initial={layer.fades ? { opacity: 0 } : false}
          animate={{ opacity: 1 }}
          transition={{ duration: SKY_FADE, ease: [0.4, 0, 0.2, 1] }}
          onAnimationComplete={() =>
            setSkies((all) => {
              const at = all.findIndex((l) => l.key === layer.key);
              return at > 0 ? all.slice(at) : all;
            })
          }
        >
          <WeatherSky condition={layer.condition} sun={sun} appear={layer.fades || show} />
        </motion.div>
      ))}
      {/* Frosted under the chart, so the line reads over any cloud. */}
      {/* Rounded itself: a backdrop blur slips past the card's rounded clip. */}
      <div className="absolute inset-x-0 bottom-0 h-[149px] rounded-b-3xl bg-white/[0.01] mask-[linear-gradient(transparent,black_24px)] backdrop-blur-[15.5px]" />

      {/* Now */}
      <Swap id={shown} className="absolute start-6 top-5 flex items-start gap-3.5">
        <p className={cx("flex items-start text-[40px] leading-[48px] font-normal", DROP_SHADOW)}>
          {f.temperature}
          <span className="sr-only">°</span>
          <Degree large className="mt-2.5" />
        </p>
        <div className="mt-[5px] flex flex-col gap-px">
          <p className={cx("text-body-2-medium", TEXT_SHADOW)}>{f.summary}</p>
          <p className={cx("flex items-center gap-[5px] text-body-2-medium opacity-50", DROP_SHADOW)}>
            <span className="inline-flex items-start">
              H:{f.high}
              <span className="sr-only">°</span>
              <Degree className="mt-[5px] ml-px" />
            </span>
            <span className="inline-flex items-start">
              L:{f.low}
              <span className="sr-only">°</span>
              <Degree className="mt-[5px] ml-px" />
            </span>
          </p>
        </div>
      </Swap>
      <Swap id={shown} className={cx("absolute start-6 top-[74px] flex max-w-[calc(100%-48px)] flex-col gap-[3px]", TEXT_SHADOW)}>
        <p className="truncate text-title-3-medium">{f.place}</p>
        <p className="text-body-medium opacity-50">{f.time}</p>
      </Swap>
      <Swap
        id={shown}
        className={cx(
          // Narrow, the stats rise to clear the place name.
          "absolute end-6 top-[25px] text-caption-1-medium @max-[27rem]:top-[18px]",
          TEXT_SHADOW,
        )}
      >
      <dl className="flex flex-col items-end gap-1 text-end @max-[27rem]:gap-px">
        <div className="flex">
          <dt>Precipitation:&nbsp;</dt>
          <dd>{f.precipitation}%</dd>
        </div>
        <div className="flex">
          <dt>Humidity:&nbsp;</dt>
          <dd>{f.humidity}%</dd>
        </div>
        <div className="flex">
          <dt>Wind:&nbsp;</dt>
          <dd>{f.wind} km/h</dd>
        </div>
      </dl>
      </Swap>

      {/* The week ahead */}
      <ol
        aria-label="The week ahead"
        className="absolute inset-x-0 top-[138px] flex scroll-px-4 gap-2 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {f.days.map((d, i) => (
          <li
            // By place in the week, so the glass stays while the days change on it.
            key={i}
            aria-label={`${d.name}: ${CONDITION_LABEL[d.condition]}, high ${d.high}°, low ${d.low}°`}
            className={cx("relative h-20 w-[63px] shrink-0 rounded-xl", GLASS)}
          >
            <GlassEdge angle={139.6} />
            <Swap id={`${shown}|${d.day}`} className="absolute inset-0">
              <div aria-hidden>
                <WeatherIcon condition={d.condition} className="absolute start-[9.5px] top-[10.5px]" />
                <span className="absolute start-[9.5px] top-[35px] text-body-2-medium">{d.day}</span>
                <Temp value={d.high} className="absolute start-[10px] top-[53px] text-caption-1-medium" />
                <Temp value={d.low} className="absolute start-[34px] top-[53px] text-caption-1-medium opacity-50" />
              </div>
            </Swap>
          </li>
        ))}
      </ol>

      {/* Today */}
      <ToggleButtonGroup
        aria-label="Chart"
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={[metric]}
        onSelectionChange={(keys) => {
          const next = [...keys][0];
          if (next === "temperature" || next === "precipitation" || next === "wind") setMetric(next);
        }}
        className={cx("absolute start-4 top-[232px] flex items-center gap-0.5 rounded-[42px] p-0.5", GLASS)}
      >
        <GlassEdge angle={175.2} />
        {METRICS.map((m) => (
          <ToggleButton
            key={m.id}
            id={m.id}
            className="relative cursor-pointer rounded-[50px] px-2 py-1 text-body-2-medium text-white outline-none focus-visible:ring-2 focus-visible:ring-white/80"
          >
            {({ isSelected }) => (
              <>
                {isSelected && (
                  <motion.span
                    layoutId={pill}
                    transition={{ duration: reduceMotion ? 0 : 0.3, ease: [0.32, 0.72, 0, 1] }}
                    className="absolute inset-0 rounded-[50px] bg-[#062c5a]/16"
                  />
                )}
                <span className="relative">{m.label}</span>
              </>
            )}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      <div role="img" aria-label={summary}>
        <Chart hours={f.hours} metric={metric} width={width} />
      </div>
    </motion.section>
  );
}
