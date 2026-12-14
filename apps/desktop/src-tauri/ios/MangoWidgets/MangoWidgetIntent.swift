import AppIntents
import WidgetKit

struct MangoWidgetEntity: AppEntity {
  static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Mango widget")
  static var defaultQuery = MangoWidgetQuery()

  let id: String
  let title: String
  let icon: String
  let details: String

  init(_ widget: SnapshotWidget) {
    id = widget.id
    title = widget.title
    icon = widget.icon
    details = widget.details
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(
      title: "\(title)",
      subtitle: details.isEmpty ? nil : "\(details)",
      image: .init(systemName: icon))
  }
}

struct MangoWidgetQuery: EntityQuery {
  func entities(for identifiers: [MangoWidgetEntity.ID]) async throws -> [MangoWidgetEntity] {
    (WidgetStore.load()?.widgets ?? [])
      .filter { identifiers.contains($0.id) }
      .map(MangoWidgetEntity.init)
  }

  func suggestedEntities() async throws -> [MangoWidgetEntity] {
    (WidgetStore.load()?.widgets ?? []).map(MangoWidgetEntity.init)
  }

  func defaultResult() async -> MangoWidgetEntity? {
    WidgetStore.load()?.widgets.first.map(MangoWidgetEntity.init)
  }
}

struct SelectMangoWidgetIntent: WidgetConfigurationIntent {
  static var title: LocalizedStringResource = "Choose a widget"
  static var description = IntentDescription("Pick one of the widgets your Mango agents built.")

  @Parameter(title: "Widget")
  var widget: MangoWidgetEntity?

  init() {}

  init(widget: MangoWidgetEntity?) {
    self.widget = widget
  }
}

struct MangoWidgetActionIntent: AppIntent {
  static var title: LocalizedStringResource = "Run a widget action"
  static var isDiscoverable = false

  @Parameter(title: "Widget")
  var widgetID: String

  @Parameter(title: "Action")
  var action: String

  init() {}

  init(widgetID: String, action: JSONValue) {
    self.widgetID = widgetID
    self.action = action.jsonString()
  }

  func perform() async throws -> some IntentResult {
    let decoded = try JSONDecoder().decode(JSONValue.self, from: Data(action.utf8))
    try WidgetStore.perform(id: widgetID, action: decoded)
    return .result()
  }
}
