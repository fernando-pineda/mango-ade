import { GenUiWeather } from "@/components/application/gen-ui/weather/gen-ui-weather"

import type { UiComponent } from "./ipc"

export default function GenerativeUiWeather({ forecast }: Extract<UiComponent, { kind: "weather" }>) {
  return <GenUiWeather forecast={forecast} />
}
