import { AreaChartCard } from "@/components/application/charts/area-chart-card"
import { BarListCard } from "@/components/application/charts/bar-list-card"
import { formatNumber } from "@/components/application/charts/chart-card"
import { ComboChartCard } from "@/components/application/charts/combo-chart-card"

import "./generative-ui-chart.css"
import type { UiComponent } from "./ipc"

type Chart = Extract<UiComponent, { kind: "chart" }>

function rows(labels: readonly string[], series: Chart["series"]) {
  return labels.map((label, index) => ({
    label,
    ...Object.fromEntries(series.map((item, key) => [`s${String(key)}`, item.values[index] ?? 0])),
  }))
}

export default function GenerativeUiChart({ chart, title, labels, series }: Chart) {
  const heading = title ?? series[0]?.label ?? "Chart"
  switch (chart) {
    case "area":
      return (
        <AreaChartCard
          data={rows(labels, series)}
          series={series.map((item, index) => ({ key: `s${String(index)}`, label: item.label }))}
          title={heading}
          variant={series.length > 1 ? "overlap" : "stacked"}
        />
      )
    case "bar": {
      const [bar, line] = series
      const barLabel = bar?.label ?? heading
      return (
        <ComboChartCard
          bar={{ key: "s0", label: barLabel }}
          caption={line === undefined ? () => barLabel : undefined}
          data={rows(labels, series)}
          line={line === undefined ? null : { key: "s1", label: line.label, format: (value) => formatNumber(Math.round(value * 10) / 10) }}
          title={heading}
        />
      )
    }
    case "ranked":
      return (
        <BarListCard
          items={labels.map((label, index) => ({ label, value: series[0]?.values[index] ?? 0 }))}
          limit={labels.length}
          metric="value"
          metricLabel={series[0]?.label ?? ""}
          title={heading}
        />
      )
  }
}
