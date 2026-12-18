import SwiftUI
import WidgetKit

struct MangoWidgetEntry: TimelineEntry {
  let date: Date
  let widget: SnapshotWidget?
  let configured: Bool
  var linkToken: String? = nil

  func at(_ date: Date) -> MangoWidgetEntry {
    MangoWidgetEntry(
      date: date, widget: widget?.at(date), configured: configured, linkToken: linkToken)
  }
}

struct MangoWidgetProvider: AppIntentTimelineProvider {
  private static let refreshInterval: TimeInterval = 30 * 60
  private static let horizon: TimeInterval = 8 * 24 * 60 * 60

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
    let now = Date()
    let current = entry(for: configuration)
    let changes = current.widget.map { Self.changes(of: $0, after: now) } ?? []
    return Timeline(
      entries: ([now] + changes).map(current.at),
      policy: .after(now.addingTimeInterval(Self.refreshInterval)))
  }

  private static func changes(of widget: SnapshotWidget, after now: Date) -> [Date] {
    guard widget.usesClock else { return [] }
    let calendar = widgetCalendar(widget.timeZone)
    var dates = Set(
      (widget.spec["reset"]?["upcoming"]?.array ?? []).compactMap(\.number).map {
        Date(timeIntervalSince1970: $0 / 1000)
      })
    let today = calendar.startOfDay(for: now)
    dates.formUnion((1...8).compactMap { calendar.date(byAdding: .day, value: $0, to: today) })
    if let hour = calendar.dateInterval(of: .hour, for: now)?.start {
      dates.formUnion((1...24).compactMap { calendar.date(byAdding: .hour, value: $0, to: hour) })
    }
    let end = now.addingTimeInterval(horizon)
    return dates.filter { $0 > now && $0 <= end }.sorted()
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
