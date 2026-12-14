import SwiftUI
import WidgetKit

@main
struct MangoWidgetBundle: WidgetBundle {
  var body: some Widget {
    MangoWidget()
  }
}

struct MangoWidget: Widget {
  let kind = "MangoWidget"

  var body: some WidgetConfiguration {
    AppIntentConfiguration(
      kind: kind, intent: SelectMangoWidgetIntent.self, provider: MangoWidgetProvider()
    ) { entry in
      MangoWidgetView(entry: entry)
    }
    .configurationDisplayName("Widgets")
    .description("Widgets your Mango agents build for you.")
    .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
  }
}
