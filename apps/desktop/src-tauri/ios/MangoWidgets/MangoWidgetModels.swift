import Foundation

let mangoAppGroup = "group.app.mango.ios"
let mangoSnapshotFile = "widgets-snapshot.json"
let mangoPendingFile = "pending-actions.json"

enum JSONValue: Codable, Hashable {
  case null
  case bool(Bool)
  case number(Double)
  case string(String)
  case array([JSONValue])
  case object([String: JSONValue])

  init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() {
      self = .null
    } else if let flag = try? container.decode(Bool.self) {
      self = .bool(flag)
    } else if let number = try? container.decode(Double.self) {
      self = .number(number)
    } else if let text = try? container.decode(String.self) {
      self = .string(text)
    } else if let items = try? container.decode([JSONValue].self) {
      self = .array(items)
    } else {
      self = .object(try container.decode([String: JSONValue].self))
    }
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .null: try container.encodeNil()
    case .bool(let flag): try container.encode(flag)
    case .number(let number): try container.encode(number)
    case .string(let text): try container.encode(text)
    case .array(let items): try container.encode(items)
    case .object(let map): try container.encode(map)
    }
  }

  subscript(key: String) -> JSONValue? {
    if case .object(let map) = self { return map[key] }
    return nil
  }

  var string: String? {
    if case .string(let text) = self { return text }
    return nil
  }

  var number: Double? {
    if case .number(let number) = self { return number }
    return nil
  }

  var array: [JSONValue]? {
    if case .array(let items) = self { return items }
    return nil
  }

  var object: [String: JSONValue]? {
    if case .object(let map) = self { return map }
    return nil
  }

  var truthy: Bool {
    switch self {
    case .null: return false
    case .bool(let flag): return flag
    case .number(let number): return number != 0
    case .string(let text): return !text.isEmpty
    case .array(let items): return !items.isEmpty
    case .object: return true
    }
  }

  var display: String {
    switch self {
    case .string(let text): return text
    case .number(let number): return formatNumber(number)
    case .bool(let flag): return flag ? "true" : "false"
    case .null, .array, .object: return ""
    }
  }

  func jsonString() -> String {
    guard let data = try? JSONEncoder().encode(self) else { return "null" }
    return String(decoding: data, as: UTF8.self)
  }
}

private let maxSafeInteger = 9_007_199_254_740_991.0

func formatNumber(_ number: Double) -> String {
  if number.rounded() == number && abs(number) <= maxSafeInteger {
    return String(Int64(number))
  }
  let text = "\(abs(number))"
  let parts = text.split(separator: "e")
  let mantissa = String(parts[0])
  let exponent = parts.count > 1 ? Int(parts[1]) ?? 0 : 0
  let point = mantissa.firstIndex(of: ".").map { mantissa.distance(from: mantissa.startIndex, to: $0) }
    ?? mantissa.count
  var digits = Array(mantissa.replacingOccurrences(of: ".", with: ""))
  var position = point + exponent
  while digits.count > 1, digits.first == "0" {
    digits.removeFirst()
    position -= 1
  }
  while digits.count > 1, digits.last == "0" { digits.removeLast() }
  let count = digits.count
  let body: String
  if count <= position && position <= 21 {
    body = String(digits) + String(repeating: "0", count: position - count)
  } else if 0 < position && position <= 21 {
    body = String(digits[..<position]) + "." + String(digits[position...])
  } else if -6 < position && position <= 0 {
    body = "0." + String(repeating: "0", count: -position) + String(digits)
  } else {
    let lead = count == 1 ? String(digits) : "\(digits[0])." + String(digits[1...])
    let power = position - 1
    body = lead + "e" + (power >= 0 ? "+" : "-") + String(abs(power))
  }
  return (number < 0 ? "-" : "") + body
}

func listIndex(_ segment: String) -> Int? {
  guard !segment.isEmpty, segment.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
  return Int(segment)
}

struct WidgetScope {
  var state: JSONValue
  var data: JSONValue
  var item: JSONValue?
  var index: Int?
  var now: JSONValue?

  func lookup(_ path: String) -> JSONValue? {
    var segments = path.trimmingCharacters(in: .whitespaces).split(
      separator: ".", omittingEmptySubsequences: false
    ).map(String.init)
    guard !segments.isEmpty else { return nil }
    let root = segments.removeFirst()
    var current: JSONValue
    switch root {
    case "state": current = state
    case "data": current = data
    case "item":
      guard let item = item else { return nil }
      current = item
    case "index":
      return index.map { .number(Double($0)) }
    case "now":
      guard let now = now else { return nil }
      current = now
    default: return nil
    }
    for (position, segment) in segments.enumerated() {
      if segment == "length" && position == segments.count - 1 {
        if case .array(let items) = current { return .number(Double(items.count)) }
        if case .string(let text) = current { return .number(Double(text.unicodeScalars.count)) }
      }
      guard let next = child(current, segment) else { return nil }
      current = next
    }
    return current
  }

  func render(_ template: String) -> String {
    var output = ""
    var rest = Substring(template)
    while let start = rest.range(of: "{{") {
      output += rest[..<start.lowerBound]
      let after = rest[start.upperBound...]
      guard let end = after.range(of: "}}") else {
        output += rest[start.lowerBound...]
        return output
      }
      if let value = lookup(String(after[..<end.lowerBound])) {
        output += value.display
      }
      rest = after[end.upperBound...]
    }
    output += rest
    return output
  }

  func resolve(_ value: JSONValue) -> JSONValue {
    switch value {
    case .string(let text): return .string(render(text))
    case .array(let items): return .array(items.map(resolve))
    case .object(let map): return .object(map.mapValues(resolve))
    default: return value
    }
  }

  func number(_ value: JSONValue?) -> Double? {
    switch value {
    case .number(let number)?: return number
    case .string(let text)?:
      let rendered = render(text).trimmingCharacters(in: .whitespaces)
      return Double(rendered)
    default: return nil
    }
  }

  func series(_ value: JSONValue?) -> [JSONValue] {
    switch value {
    case .array(let items)?: return items
    case .string(let path)?: return lookup(path)?.array ?? []
    default: return []
    }
  }

  func visible(_ node: JSONValue) -> Bool {
    guard let condition = node["when"], let path = condition["path"]?.string else { return true }
    let value = lookup(path)
    var shown: Bool
    if let other = condition["equals_path"]?.string {
      if let value = value, let expected = lookup(other) {
        shown = value == expected
      } else {
        shown = false
      }
    } else if let expected = condition["equals"] {
      shown = (value ?? .null) == expected
    } else {
      shown = value?.truthy ?? false
    }
    if condition["not"]?.truthy == true { shown.toggle() }
    return shown
  }
}

private let weekdayNames = [
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
]
private let monthNames = [
  "January", "February", "March", "April", "May", "June", "July", "August", "September",
  "October", "November", "December",
]

func widgetCalendar(_ zone: TimeZone) -> Calendar {
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = zone
  return calendar
}

func nowScope(_ date: Date, _ zone: TimeZone) -> JSONValue {
  let calendar = widgetCalendar(zone)
  let parts = calendar.dateComponents([.year, .month, .day, .hour, .weekday], from: date)
  let year = parts.year ?? 0
  let month = parts.month ?? 1
  let day = parts.day ?? 1
  let weekday = ((parts.weekday ?? 2) + 5) % 7
  let weekdayName = weekdayNames[weekday]
  let monthName = monthNames[month - 1]
  return .object([
    "date": .string(String(format: "%04d-%02d-%02d", year, month, day)),
    "year": .number(Double(year)),
    "month": .number(Double(month)),
    "day": .number(Double(day)),
    "weekday": .number(Double(weekday)),
    "weekday_name": .string(weekdayName),
    "weekday_short": .string(String(weekdayName.prefix(3))),
    "month_name": .string(monthName),
    "month_short": .string(String(monthName.prefix(3))),
    "hour": .number(Double(parts.hour ?? 0)),
    "days_in_month": .number(Double(calendar.range(of: .day, in: .month, for: date)?.count ?? 0)),
  ])
}

func rolled(_ spec: JSONValue, at date: Date) -> JSONValue {
  guard case .object(var map) = spec, case .object(var reset)? = map["reset"],
    case .object(let patch)? = reset["state"],
    let upcoming = reset["upcoming"]?.array?.compactMap(\.number)
  else { return spec }
  let now = date.timeIntervalSince1970 * 1000
  guard let last = upcoming.filter({ $0 <= now }).max() else { return spec }
  var state = map["state"]?.object ?? [:]
  for (key, value) in patch {
    if value == .null {
      state.removeValue(forKey: key)
    } else {
      state[key] = value
    }
  }
  reset["upcoming"] = .array(upcoming.filter { $0 > now }.map(JSONValue.number))
  reset["last_at"] = .number(last)
  map["state"] = .object(state)
  map["reset"] = .object(reset)
  return .object(map)
}

private func child(_ value: JSONValue, _ segment: String) -> JSONValue? {
  switch value {
  case .object(let map): return map[segment]
  case .array(let items):
    guard let index = listIndex(segment), index < items.count else { return nil }
    return items[index]
  default: return nil
  }
}

enum WidgetActionError: Error {
  case invalid(String)
}

func statePath(_ path: String) -> [String] {
  var trimmed = path.trimmingCharacters(in: .whitespaces)
  if trimmed.hasPrefix("state.") { trimmed.removeFirst(6) }
  return trimmed.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
}

func applyAction(_ action: JSONValue, to state: inout JSONValue) throws -> Bool {
  guard let type = action["type"]?.string else { throw WidgetActionError.invalid("no type") }
  if state.object == nil, ["increment", "set_state", "toggle_state"].contains(type) {
    state = .object([:])
  }
  switch type {
  case "increment":
    let segments = statePath(action["path"]?.string ?? "")
    let current: Double
    switch get(state, segments) {
    case nil, .null?: current = 0
    case .number(let number)?: current = number
    default: throw WidgetActionError.invalid("not a number")
    }
    var next = current + (action["delta"]?.number ?? 1)
    if let minimum = action["min"]?.number { next = max(next, minimum) }
    if let maximum = action["max"]?.number { next = min(next, maximum) }
    try set(&state, segments, .number(next))
    return true
  case "set_state":
    try set(&state, statePath(action["path"]?.string ?? ""), action["value"] ?? .null)
    return true
  case "toggle_state":
    let segments = statePath(action["path"]?.string ?? "")
    let current: Bool
    switch get(state, segments) {
    case nil, .null?: current = false
    case .bool(let flag)?: current = flag
    default: throw WidgetActionError.invalid("not true or false")
    }
    try set(&state, segments, .bool(!current))
    return true
  default:
    return false
  }
}

private func get(_ value: JSONValue, _ segments: [String]) -> JSONValue? {
  var current = value
  for segment in segments {
    guard let next = child(current, segment) else { return nil }
    current = next
  }
  return current
}

private func set(_ root: inout JSONValue, _ segments: [String], _ value: JSONValue) throws {
  guard let first = segments.first, !first.isEmpty else {
    throw WidgetActionError.invalid("empty path")
  }
  if segments.count == 1 {
    switch root {
    case .object(var map):
      map[first] = value
      root = .object(map)
    case .array(var items):
      guard let index = listIndex(first), index < items.count else {
        throw WidgetActionError.invalid("index out of range")
      }
      items[index] = value
      root = .array(items)
    default:
      throw WidgetActionError.invalid("not an object or a list")
    }
    return
  }
  let rest = Array(segments.dropFirst())
  switch root {
  case .object(var map):
    var next = map[first] ?? .object([:])
    try set(&next, rest, value)
    map[first] = next
    root = .object(map)
  case .array(var items):
    guard let index = listIndex(first), index < items.count else {
      throw WidgetActionError.invalid("index out of range")
    }
    var next = items[index]
    try set(&next, rest, value)
    items[index] = next
    root = .array(items)
  default:
    throw WidgetActionError.invalid("not an object or a list")
  }
}

struct SnapshotWidget: Codable, Hashable {
  let place: String
  let slug: String
  let createdByBot: UInt64?
  var spec: JSONValue

  var id: String { "\(place)/\(slug)" }
  var title: String { spec["title"]?.string ?? slug }
  var icon: String { spec["icon"]?.string ?? "square.grid.2x2" }
  var details: String { spec["description"]?.string ?? "" }
  var timeZone: TimeZone { spec["timezone"]?.string.flatMap(TimeZone.init(identifier:)) ?? .current }

  var usesClock: Bool {
    spec["reset"]?.object != nil
      || [spec["layout"], spec["layouts"], spec["url"]].contains {
        $0?.jsonString().range(of: #""now\.|\{\{\s*now\."#, options: .regularExpression) != nil
      }
  }

  func at(_ date: Date) -> SnapshotWidget {
    var widget = self
    widget.spec = rolled(spec, at: date)
    return widget
  }

  func scope(at date: Date) -> WidgetScope {
    WidgetScope(
      state: spec["state"] ?? .object([:]), data: spec["data"] ?? .object([:]),
      now: nowScope(date, timeZone))
  }
}

struct WidgetSnapshot: Codable {
  var version: Int
  var updatedAtMs: Double
  var linkToken: String?
  var widgets: [SnapshotWidget]
}

struct PendingAction: Codable {
  let id: String
  let place: String
  let slug: String
  let action: JSONValue
  let atMs: Double
}

enum WidgetStore {
  static func container() -> URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: mangoAppGroup)
  }

  static func load() -> WidgetSnapshot? {
    guard let url = container()?.appendingPathComponent(mangoSnapshotFile) else { return nil }
    var snapshot: WidgetSnapshot?
    var error: NSError?
    NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &error) { target in
      if let data = try? Data(contentsOf: target) {
        snapshot = try? JSONDecoder().decode(WidgetSnapshot.self, from: data)
      }
    }
    return snapshot
  }



  static func perform(id: String, action: JSONValue) throws {
    guard let container = container() else { return }
    let snapshotURL = container.appendingPathComponent(mangoSnapshotFile)
    let pendingURL = container.appendingPathComponent(mangoPendingFile)
    var failure: Error?
    var coordinationError: NSError?
    NSFileCoordinator().coordinate(
      writingItemAt: snapshotURL, options: .forMerging,
      writingItemAt: pendingURL, options: .forMerging, error: &coordinationError
    ) { snapshotTarget, pendingTarget in
      do {
        let data = try Data(contentsOf: snapshotTarget)
        var snapshot = try JSONDecoder().decode(WidgetSnapshot.self, from: data)
        guard let index = snapshot.widgets.firstIndex(where: { $0.id == id }) else { return }
        var widget = snapshot.widgets[index].at(Date())
        var state = widget.spec["state"] ?? .object([:])
        let changed = try applyAction(action, to: &state)
        guard changed || action["type"]?.string == "refresh" else { return }
        if changed, case .object(var map) = widget.spec {
          map["state"] = state
          widget.spec = .object(map)
          snapshot.widgets[index] = widget
          try JSONEncoder().encode(snapshot).write(to: snapshotTarget, options: .atomic)
        }
        var pending: [PendingAction] = []
        if let data = try? Data(contentsOf: pendingTarget) {
          pending = (try? JSONDecoder().decode([PendingAction].self, from: data)) ?? []
        }
        pending.append(
          PendingAction(
            id: UUID().uuidString, place: widget.place, slug: widget.slug, action: action,
            atMs: Date().timeIntervalSince1970 * 1000))
        try JSONEncoder().encode(pending).write(to: pendingTarget, options: .atomic)
      } catch {
        failure = error
      }
    }
    if let error = failure ?? coordinationError { throw error }
  }
}
