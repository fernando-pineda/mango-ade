import { cx } from "@/utils/cx";

export type LimitTone = "default" | "warm" | "hot";

export type UsageLimit = {
  label: string;
  value: string;
  used?: number;
  resets?: string;
  tone?: LimitTone;
};

export interface AgentLimitsCardProps {
  title: string;
  caption?: string;
  limits: UsageLimit[];
  className?: string;
}

const BAR_TONE: Record<LimitTone, string> = {
  default: "bg-chart-6",
  warm: "bg-chart-8",
  hot: "bg-text-destructive",
};

export const LIMIT_VALUE_TONE: Record<LimitTone, string> = {
  default: "text-text-primary",
  warm: "text-status-yellow-text",
  hot: "text-text-destructive",
};

function Bar({ used, tone }: { used: number; tone: LimitTone }) {
  return (
    <div aria-hidden className="flex h-1.5 w-full overflow-hidden rounded-full bg-chart-track">
      <div
        className={cx("h-full rounded-full transition-[width] duration-500 ease-out motion-reduce:transition-none", BAR_TONE[tone])}
        style={{ width: `${String(Math.round(Math.max(0, Math.min(1, used)) * 100))}%` }}
      />
    </div>
  );
}

export function AgentLimitsCard({ title, caption, limits, className }: AgentLimitsCardProps) {
  return (
    <section className={cx("flex w-full min-w-0 flex-col rounded-2xl bg-background-secondary-default px-4 pt-2.5 pb-4", className)}>
      <div className="flex items-center justify-between gap-3 py-1">
        <span className="min-w-0 truncate text-body-medium text-text-secondary">{title}</span>
        {caption && <span className="shrink-0 text-body-regular text-text-tertiary tabular-nums">{caption}</span>}
      </div>
      {limits.length > 0 && (
        <>
          <div className="my-2 h-px w-full bg-separator-border-strong" />
          <div className="flex flex-col gap-3 pt-1">
            {limits.map((limit, index) => (
              <div key={index} className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate text-body-medium text-text-primary" title={limit.label}>{limit.label}</span>
                  <span className="flex shrink-0 items-baseline gap-2">
                    {limit.resets && <span className="text-caption-1-regular text-text-tertiary">{limit.resets}</span>}
                    <span className={cx("min-w-9 text-end text-body-medium tabular-nums", LIMIT_VALUE_TONE[limit.tone ?? "default"])}>
                      {limit.value}
                    </span>
                  </span>
                </div>
                {limit.used !== undefined && <Bar used={limit.used} tone={limit.tone ?? "default"} />}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
