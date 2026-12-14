import AppIntents
import SwiftUI
import WidgetKit

struct WidgetTheme {
  let background: JSONValue?
  let text: Color
  let secondary: Color
  let accent: Color
  let surface: Color

  init(_ spec: JSONValue) {
    let theme = spec["theme"]
    background = theme?["background"]
    text = parseColor(theme?["text"]?.string) ?? .primary
    secondary = parseColor(theme?["secondary"]?.string) ?? .secondary
    accent = parseColor(theme?["accent"]?.string) ?? .accentColor
    surface = parseColor(theme?["surface"]?.string) ?? Color(.secondarySystemBackground)
  }

  func color(_ name: String?, fallback: Color) -> Color {
    guard let name = name else { return fallback }
    switch name {
    case "accent", "primary": return accent
    case "text": return text
    case "secondary": return secondary
    case "surface": return surface
    case "background": return background == nil ? Color(.systemBackground) : surface
    default: return parseColor(name) ?? fallback
    }
  }

  func fill(_ value: JSONValue?) -> AnyShapeStyle? {
    switch value {
    case .string(let name)?:
      return AnyShapeStyle(color(name, fallback: .clear))
    case .object(let gradient)?:
      let colors = (gradient["colors"]?.array ?? []).compactMap { color($0.string, fallback: .clear) }
      let (start, end): (UnitPoint, UnitPoint)
      switch gradient["direction"]?.string {
      case "horizontal": (start, end) = (.leading, .trailing)
      case "diagonal": (start, end) = (.topLeading, .bottomTrailing)
      default: (start, end) = (.top, .bottom)
      }
      return AnyShapeStyle(LinearGradient(colors: colors, startPoint: start, endPoint: end))
    default:
      return nil
    }
  }
}

private let namedColors: [String: Color] = [
  "white": .white, "black": .black, "clear": .clear, "red": .red, "orange": .orange,
  "yellow": .yellow, "green": .green, "mint": .mint, "teal": .teal, "cyan": .cyan,
  "blue": .blue, "indigo": .indigo, "purple": .purple, "pink": .pink, "brown": .brown,
  "gray": .gray,
]

func boundedInt(_ value: Double?, _ range: ClosedRange<Int>) -> Int? {
  guard let value = value, value.isFinite else { return nil }
  return Int(min(max(value.rounded(.towardZero), Double(range.lowerBound)), Double(range.upperBound)))
}

func linkComponent(_ value: String) -> String {
  value.addingPercentEncoding(
    withAllowedCharacters: CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/")))
    ?? value
}

func mangoLink(_ path: String, _ query: [URLQueryItem] = []) -> URL? {
  var components = URLComponents(string: "mango://\(path)")
  components?.queryItems = query.isEmpty ? nil : query
  return components?.url
}

func tapURL(_ widget: SnapshotWidget) -> URL? {
  let fallback = mangoLink("widget/\(linkComponent(widget.place))/\(linkComponent(widget.slug))")
  let scope = WidgetScope(
    state: widget.spec["state"] ?? .object([:]), data: widget.spec["data"] ?? .object([:]))
  guard let raw = widget.spec["url"]?.string, case let target = scope.render(raw), !target.isEmpty
  else { return fallback }
  if target.lowercased().hasPrefix("mango://") { return URL(string: target) ?? fallback }
  return mangoLink("open", [URLQueryItem(name: "url", value: target)]) ?? fallback
}

func parseColor(_ value: String?) -> Color? {
  guard let value = value else { return nil }
  if let named = namedColors[value] { return named }
  guard value.hasPrefix("#") else { return nil }
  var hex = String(value.dropFirst())
  if hex.count == 3 { hex = hex.map { "\($0)\($0)" }.joined() }
  if hex.count == 6 { hex += "FF" }
  guard hex.count == 8, let raw = UInt64(hex, radix: 16) else { return nil }
  return Color(
    .sRGB,
    red: Double((raw >> 24) & 0xFF) / 255,
    green: Double((raw >> 16) & 0xFF) / 255,
    blue: Double((raw >> 8) & 0xFF) / 255,
    opacity: Double(raw & 0xFF) / 255)
}

struct MangoWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: MangoWidgetEntry

  var body: some View {
    if let widget = entry.widget {
      let theme = WidgetTheme(widget.spec)
      content(widget, theme: theme)
        .foregroundStyle(theme.text)
        .widgetURL(tapURL(widget))
        .containerBackground(for: .widget) {
          Rectangle().fill(theme.fill(theme.background) ?? AnyShapeStyle(Color(.systemBackground)))
        }
    } else {
      VStack(spacing: 6) {
        Image(systemName: "square.grid.2x2").font(.title2)
        Text(entry.configured ? "This widget was deleted" : "Select a Mango widget")
          .font(.footnote.weight(.semibold))
          .multilineTextAlignment(.center)
        Text("Touch and hold, then Edit Widget")
          .font(.caption2)
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
      }
      .containerBackground(for: .widget) { Color(.systemBackground) }
    }
  }

  @ViewBuilder
  private func content(_ widget: SnapshotWidget, theme: WidgetTheme) -> some View {
    let size = sizeName
    let sizes = widget.spec["supported_sizes"]?.array?.compactMap(\.string)
    if let sizes = sizes, !sizes.contains(size) {
      Text("\(widget.title) has no \(size) size")
        .font(.footnote)
        .multilineTextAlignment(.center)
    } else {
      let layout = widget.spec["layouts"]?[size] ?? widget.spec["layout"] ?? .null
      let scope = WidgetScope(
        state: widget.spec["state"] ?? .object([:]), data: widget.spec["data"] ?? .object([:]))
      NodeView(
        node: layout, scope: scope,
        context: NodeContext(widget: widget, theme: theme, linkToken: entry.linkToken))
    }
  }

  private var sizeName: String {
    switch family {
    case .systemSmall: return "small"
    case .systemLarge, .systemExtraLarge: return "large"
    default: return "medium"
    }
  }
}

struct NodeContext {
  let widget: SnapshotWidget
  let theme: WidgetTheme
  let linkToken: String?
}

struct NodeView: View {
  let node: JSONValue
  let scope: WidgetScope
  let context: NodeContext

  var body: some View {
    if scope.visible(node) {
      rendered
    }
  }

  private var theme: WidgetTheme { context.theme }

  private func children() -> [JSONValue] {
    node["children"]?.array ?? []
  }

  private func double(_ key: String) -> Double? {
    scope.number(node[key])
  }

  private func cgFloat(_ key: String) -> CGFloat? {
    double(key).map { CGFloat($0) }
  }

  private func font(defaultSize: Double) -> Font {
    let weight: Font.Weight
    switch node["weight"]?.string {
    case "medium": weight = .medium
    case "semibold": weight = .semibold
    case "bold": weight = .bold
    case "heavy": weight = .heavy
    case "black": weight = .black
    default: weight = .regular
    }
    let design: Font.Design
    switch node["design"]?.string {
    case "rounded": design = .rounded
    case "monospaced": design = .monospaced
    case "serif": design = .serif
    default: design = .default
    }
    return .system(size: double("size") ?? defaultSize, weight: weight, design: design)
  }

  private var horizontal: HorizontalAlignment {
    switch node["align"]?.string {
    case "start": return .leading
    case "end": return .trailing
    default: return .center
    }
  }

  private var vertical: VerticalAlignment {
    switch node["align"]?.string {
    case "start": return .top
    case "end": return .bottom
    default: return .center
    }
  }

  private var textAlignment: TextAlignment {
    switch node["align"]?.string {
    case "start": return .leading
    case "end": return .trailing
    default: return .center
    }
  }

  private var zAlignment: Alignment {
    switch node["align"]?.string {
    case "top": return .top
    case "bottom": return .bottom
    case "leading": return .leading
    case "trailing": return .trailing
    case "top_leading": return .topLeading
    case "top_trailing": return .topTrailing
    case "bottom_leading": return .bottomLeading
    case "bottom_trailing": return .bottomTrailing
    default: return .center
    }
  }

  private func child(_ value: JSONValue, item: JSONValue? = nil, index: Int? = nil) -> NodeView {
    var next = scope
    if let item = item {
      next.item = item
      next.index = index
    }
    return NodeView(node: value, scope: next, context: context)
  }

  @ViewBuilder
  private var rendered: some View {
    switch node["type"]?.string {
    case "vstack":
      VStack(alignment: horizontal, spacing: cgFloat("spacing")) {
        ForEach(Array(children().enumerated()), id: \.offset) { _, value in child(value) }
      }
      .padding(cgFloat("padding") ?? 0)
    case "hstack":
      HStack(alignment: vertical, spacing: cgFloat("spacing")) {
        ForEach(Array(children().enumerated()), id: \.offset) { _, value in child(value) }
      }
      .padding(cgFloat("padding") ?? 0)
    case "zstack":
      ZStack(alignment: zAlignment) {
        ForEach(Array(children().enumerated()), id: \.offset) { _, value in child(value) }
      }
    case "grid":
      grid
    case "spacer":
      Spacer(minLength: cgFloat("min"))
    case "divider":
      Rectangle()
        .fill(theme.color(node["color"]?.string, fallback: theme.secondary.opacity(0.3)))
        .frame(height: 1)
    case "box":
      box
    case "text":
      tabular(Text(scope.render(node["content"]?.string ?? "")))
        .font(font(defaultSize: 14))
        .foregroundStyle(theme.color(node["color"]?.string, fallback: theme.text))
        .multilineTextAlignment(textAlignment)
        .lineLimit(boundedInt(node["max_lines"]?.number, 1...100))
    case "timer":
      timer
    case "icon":
      Image(systemName: scope.render(node["name"]?.string ?? "questionmark"))
        .font(.system(size: double("size") ?? 16))
        .foregroundStyle(theme.color(node["color"]?.string, fallback: theme.text))
    case "badge":
      badge
    case "progress":
      progress
    case "bar_chart":
      BarChartView(node: node, scope: scope, theme: theme)
    case "sparkline":
      SparklineView(node: node, scope: scope, theme: theme)
    case "dot_grid":
      DotGridView(node: node, scope: scope, theme: theme)
    case "button":
      button
    case "toggle":
      toggle
    case "repeat":
      repeated
    default:
      EmptyView()
    }
  }

  private func tabular(_ text: Text) -> Text {
    node["tabular"]?.truthy == true ? text.monospacedDigit() : text
  }

  private var grid: some View {
    let columns = boundedInt(node["columns"]?.number, 1...6) ?? 2
    let items = children()
    let rows = stride(from: 0, to: items.count, by: columns).map {
      Array(items[$0..<min($0 + columns, items.count)])
    }
    let spacing = cgFloat("spacing") ?? 6
    return Grid(horizontalSpacing: spacing, verticalSpacing: spacing) {
      ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
        GridRow {
          ForEach(Array(row.enumerated()), id: \.offset) { _, value in child(value) }
        }
      }
    }
  }

  private var box: some View {
    let radius = cgFloat("radius") ?? 0
    let expand = node["expand"]?.truthy ?? false
    let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
    return child(node["child"] ?? .null)
      .padding(cgFloat("padding") ?? 0)
      .frame(maxWidth: expand ? .infinity : nil, maxHeight: expand ? .infinity : nil)
      .background(shape.fill(theme.fill(node["background"]) ?? AnyShapeStyle(Color.clear)))
      .overlay(
        shape.stroke(
          theme.color(node["border"]?["color"]?.string, fallback: .clear),
          lineWidth: CGFloat(node["border"]?["width"]?.number ?? 1))
      )
      .clipShape(shape)
  }

  @ViewBuilder
  private var timer: some View {
    let target = scope.render(node["target"]?.string ?? "")
    if let date = parseDate(target) {
      Group {
        switch node["style"]?.string {
        case "relative": Text(date, style: .relative)
        case "date": Text(date, style: .date)
        case "time": Text(date, style: .time)
        default: Text(date, style: .timer)
        }
      }
      .font(font(defaultSize: 14))
      .monospacedDigit()
      .foregroundStyle(theme.color(node["color"]?.string, fallback: theme.text))
      .multilineTextAlignment(textAlignment)
    } else {
      Text(target).font(font(defaultSize: 14))
    }
  }

  private var badge: some View {
    let tone = node["tone"]?.string
    let toneColor: Color
    switch tone {
    case "accent": toneColor = theme.accent
    case "success": toneColor = .green
    case "warning": toneColor = .orange
    case "danger": toneColor = .red
    default: toneColor = theme.secondary
    }
    return Text(scope.render(node["label"]?.string ?? ""))
      .font(.system(size: 11, weight: .semibold))
      .lineLimit(1)
      .padding(.horizontal, 7)
      .padding(.vertical, 3)
      .foregroundStyle(theme.color(node["color"]?.string, fallback: toneColor))
      .background(
        Capsule().fill(theme.color(node["background"]?.string, fallback: toneColor.opacity(0.16))))
  }

  @ViewBuilder
  private var progress: some View {
    let value = min(1, max(0, scope.number(node["value"]) ?? 0))
    let color = theme.color(node["color"]?.string, fallback: theme.accent)
    let track = theme.color(node["track_color"]?.string, fallback: color.opacity(0.2))
    let label = node["label"]?.string.map(scope.render)
    if node["style"]?.string == "ring" {
      let size = cgFloat("size") ?? 44
      ZStack {
        Circle().stroke(track, lineWidth: size / 9)
        Circle().trim(from: 0, to: value).stroke(
          color, style: StrokeStyle(lineWidth: size / 9, lineCap: .round)
        )
        .rotationEffect(.degrees(-90))
        if let label = label {
          Text(label).font(.system(size: size / 4, weight: .semibold)).monospacedDigit()
        }
      }
      .frame(width: size, height: size)
    } else {
      VStack(alignment: .leading, spacing: 3) {
        if let label = label {
          Text(label).font(.system(size: 11, weight: .medium)).foregroundStyle(theme.secondary)
        }
        GeometryReader { proxy in
          ZStack(alignment: .leading) {
            Capsule().fill(track)
            Capsule().fill(color).frame(width: proxy.size.width * value)
          }
        }
        .frame(height: cgFloat("size") ?? 6)
      }
    }
  }

  @ViewBuilder
  private var button: some View {
    let action = scope.resolve(node["action"] ?? .null)
    let label = ButtonLabel(node: node, scope: scope, context: context)
    if let url = link(for: action) {
      Link(destination: url) { label }
    } else {
      Button(intent: MangoWidgetActionIntent(widgetID: context.widget.id, action: action)) {
        label
      }
      .buttonStyle(.plain)
    }
  }

  private var toggle: some View {
    let key = scope.render(node["state_key"]?.string ?? "")
    let isOn = scope.lookup((["state"] + statePath(key)).joined(separator: "."))?.truthy ?? false
    let action =
      node["action"].map(scope.resolve) ?? .object(["type": .string("toggle_state"), "path": .string(key)])
    let color = theme.color(node["color"]?.string, fallback: theme.accent)
    return Button(intent: MangoWidgetActionIntent(widgetID: context.widget.id, action: action)) {
      HStack(spacing: 6) {
        Image(systemName: isOn ? "checkmark.circle.fill" : "circle")
          .foregroundStyle(isOn ? color : theme.secondary)
        Text(scope.render(node["label"]?.string ?? ""))
          .font(.system(size: 13))
          .strikethrough(isOn)
          .foregroundStyle(isOn ? theme.secondary : theme.text)
          .lineLimit(1)
      }
    }
    .buttonStyle(.plain)
  }

  private var repeated: some View {
    let items = scope.lookup(node["items"]?.string ?? "")?.array ?? []
    let limit = boundedInt(node["limit"]?.number, 0...items.count) ?? items.count
    let shown = Array(items.prefix(max(0, limit)).enumerated())
    let template = node["child"] ?? .null
    let spacing = cgFloat("spacing")
    return Group {
      if node["direction"]?.string == "horizontal" {
        HStack(spacing: spacing) {
          ForEach(shown, id: \.offset) { index, item in child(template, item: item, index: index) }
        }
      } else {
        VStack(alignment: .leading, spacing: spacing) {
          ForEach(shown, id: \.offset) { index, item in child(template, item: item, index: index) }
        }
      }
    }
  }

  private func link(for action: JSONValue) -> URL? {
    let place = linkComponent(action["place"]?.string ?? context.widget.place)
    switch action["type"]?.string {
    case "open_url":
      return mangoLink("open", [URLQueryItem(name: "url", value: action["url"]?.string ?? "")])
    case "open_app":
      return mangoLink("app/\(place)/\(linkComponent(action["slug"]?.string ?? ""))")
    case "open_bot":
      let bot = action["bot_id"]?.number.flatMap { UInt64(exactly: $0) }.map(String.init)
        ?? context.widget.createdByBot.map(String.init) ?? ""
      var query: [URLQueryItem] = []
      if let prompt = action["prompt"]?.string { query.append(URLQueryItem(name: "prompt", value: prompt)) }
      if action["auto_send"]?.truthy == true {
        query.append(URLQueryItem(name: "send", value: "1"))
        if let token = context.linkToken { query.append(URLQueryItem(name: "token", value: token)) }
      }
      return mangoLink("bot/\(place)/\(bot)", query)
    default:
      return nil
    }
  }
}

struct ButtonLabel: View {
  let node: JSONValue
  let scope: WidgetScope
  let context: NodeContext

  var body: some View {
    let theme = context.theme
    let color = theme.color(node["color"]?.string, fallback: theme.accent)
    let style = node["style"]?.string ?? "filled"
    let content = HStack(spacing: 4) {
      if let icon = node["icon"]?.string {
        Image(systemName: scope.render(icon))
      }
      if let label = node["label"]?.string {
        Text(scope.render(label)).lineLimit(1)
      }
      if let child = node["child"] {
        NodeView(node: child, scope: scope, context: context)
      }
    }
    .font(.system(size: 13, weight: .semibold))
    .padding(.horizontal, style == "plain" ? 0 : 10)
    .padding(.vertical, style == "plain" ? 0 : 6)
    switch style {
    case "tinted":
      content.foregroundStyle(color).background(Capsule().fill(color.opacity(0.18)))
    case "bordered":
      content.foregroundStyle(color).overlay(Capsule().stroke(color, lineWidth: 1))
    case "plain":
      content.foregroundStyle(color)
    default:
      content.foregroundStyle(labelColor(on: node["color"]?.string))
        .background(Capsule().fill(color))
    }
  }
}

private func labelColor(on color: String?) -> Color {
  guard let color = color, color.hasPrefix("#"), color.count >= 7,
    let raw = UInt64(color.dropFirst().prefix(6), radix: 16)
  else { return .white }
  let red = Double((raw >> 16) & 0xFF)
  let green = Double((raw >> 8) & 0xFF)
  let blue = Double(raw & 0xFF)
  return (0.299 * red + 0.587 * green + 0.114 * blue) > 160 ? .black : .white
}

func parseDate(_ text: String) -> Date? {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  if let date = formatter.date(from: text) { return date }
  formatter.formatOptions = [.withInternetDateTime]
  return formatter.date(from: text)
}

struct BarChartView: View {
  let node: JSONValue
  let scope: WidgetScope
  let theme: WidgetTheme

  var body: some View {
    let values = scope.series(node["values"]).compactMap(\.number)
    let labels = scope.series(node["labels"]).map(\.display)
    let peak = max(values.max() ?? 1, 1e-9)
    let height = CGFloat(scope.number(node["height"]) ?? 60)
    let color = theme.color(node["color"]?.string, fallback: theme.accent)
    let showLabels = node["show_labels"]?.truthy ?? false
    return HStack(alignment: .bottom, spacing: 4) {
      ForEach(Array(values.enumerated()), id: \.offset) { index, value in
        VStack(spacing: 2) {
          RoundedRectangle(cornerRadius: 3, style: .continuous)
            .fill(color)
            .frame(height: max(2, height * CGFloat(value / peak)))
          if showLabels {
            Text(index < labels.count ? labels[index] : "")
              .font(.system(size: 9, weight: .medium))
              .foregroundStyle(theme.secondary)
          }
        }
        .frame(maxWidth: .infinity)
      }
    }
    .frame(height: height + (showLabels ? 14 : 0), alignment: .bottom)
  }
}

struct SparklineView: View {
  let node: JSONValue
  let scope: WidgetScope
  let theme: WidgetTheme

  var body: some View {
    let values = scope.series(node["values"]).compactMap(\.number)
    let color = theme.color(node["color"]?.string, fallback: theme.accent)
    let lineWidth = CGFloat(scope.number(node["line_width"]) ?? 2)
    let fill = node["fill"]?.truthy ?? false
    return GeometryReader { proxy in
      let points = sparklinePoints(values, in: proxy.size)
      ZStack {
        if fill, let first = points.first, let last = points.last {
          Path { path in
            path.move(to: CGPoint(x: first.x, y: proxy.size.height))
            points.forEach { path.addLine(to: $0) }
            path.addLine(to: CGPoint(x: last.x, y: proxy.size.height))
            path.closeSubpath()
          }
          .fill(LinearGradient(colors: [color.opacity(0.35), color.opacity(0)], startPoint: .top, endPoint: .bottom))
        }
        Path { path in
          guard let first = points.first else { return }
          path.move(to: first)
          points.dropFirst().forEach { path.addLine(to: $0) }
        }
        .stroke(color, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round, lineJoin: .round))
      }
    }
    .frame(height: CGFloat(scope.number(node["height"]) ?? 40))
  }
}

func sparklinePoints(_ values: [Double], in size: CGSize) -> [CGPoint] {
  guard values.count > 1, let low = values.min(), let high = values.max() else { return [] }
  let range = max(high - low, 1e-9)
  return values.enumerated().map { index, value in
    CGPoint(
      x: size.width * CGFloat(index) / CGFloat(values.count - 1),
      y: size.height - size.height * CGFloat((value - low) / range))
  }
}

struct DotGridView: View {
  let node: JSONValue
  let scope: WidgetScope
  let theme: WidgetTheme

  var body: some View {
    let states = scope.series(node["states"]).map(\.display)
    let total = states.isEmpty ? boundedInt(scope.number(node["total"]), 0...400) ?? 0 : states.count
    let filled = boundedInt(scope.number(node["filled"]), 0...400) ?? 0
    let columns = boundedInt(node["columns"]?.number, 1...60) ?? 7
    let dot = CGFloat(scope.number(node["dot_size"]) ?? 8)
    let spacing = CGFloat(scope.number(node["spacing"]) ?? 3)
    let color = theme.color(node["color"]?.string, fallback: theme.accent)
    let empty = theme.color(node["empty_color"]?.string, fallback: theme.secondary.opacity(0.25))
    let palette = node["colors"]?.object ?? [:]
    let rows = stride(from: 0, to: max(0, min(total, 400)), by: columns).map {
      Array($0..<min($0 + columns, total))
    }
    return Grid(horizontalSpacing: spacing, verticalSpacing: spacing) {
      ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
        GridRow {
          ForEach(row, id: \.self) { index in
            Circle()
              .fill(
                states.isEmpty
                  ? (index < filled ? color : empty)
                  : theme.color(palette[states[index]]?.string, fallback: empty)
              )
              .frame(width: dot, height: dot)
          }
        }
      }
    }
  }
}
