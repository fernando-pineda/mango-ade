import SwiftUI
import WidgetKit

struct MangoWidgetEntry: TimelineEntry {
  let date: Date
  let widget: SnapshotWidget?
  let configured: Bool
  var linkToken: String? = nil
}

struct MangoWidgetProvider: AppIntentTimelineProvider {
  private static let refreshInterval: TimeInterval = 30 * 60

  func placeholder(in context: Context) -> MangoWidgetEntry {
    MangoWidgetEntry(date: Date(), widget: nil, configured: true)
  }

  func snapshot(for configuration: SelectMangoWidgetIntent, in context: Context) async
    -> MangoWidgetEntry
  {
    entry(for: configuration)
  }

  func timeline(for configuration: SelectMangoWidgetIntent, in context: Context) async -> Timeline<
    MangoWidgetEntry
  > {
    Timeline(
      entries: [entry(for: configuration)],
      policy: .after(Date().addingTimeInterval(Self.refreshInterval)))
  }

  private func entry(for configuration: SelectMangoWidgetIntent) -> MangoWidgetEntry {
    guard let id = configuration.widget?.id else {
      return MangoWidgetEntry(date: Date(), widget: nil, configured: false)
    }
    let snapshot = WidgetStore.load()
    return MangoWidgetEntry(
      date: Date(), widget: snapshot?.widgets.first { $0.id == id }, configured: true,
      linkToken: snapshot?.linkToken)
  }
}
