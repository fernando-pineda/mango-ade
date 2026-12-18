import Foundation

struct RawNode {
    var parent = -1
    var role = ""
    var subrole = ""
    var title = ""
    var desc = ""
    var value = ""
    var placeholder = ""
    var rect: [Int]?
    var disabled = false
    var focused = false
    var selected = false
    var url = ""
    var low = 0.0
    var high = 0.0
}

struct ScreenRow: Equatable {
    let role: String
    let name: String
    let value: String
    let focused: Bool
    let selected: Bool
    let node: Int
}

struct ScreenList {
    let window: String
    let url: String
    let rows: [ScreenRow]
}

enum ScreenText {
    static func isSpace(_ scalar: Unicode.Scalar) -> Bool {
        scalar.properties.isWhitespace || (0x1C...0x1F).contains(scalar.value)
    }

    static func tidy(_ text: String, _ limit: Int) -> String {
        var words: [[Unicode.Scalar]] = []
        var word: [Unicode.Scalar] = []
        for scalar in text.unicodeScalars {
            if scalar.value == 0x200E || scalar.value == 0x202A { continue }
            if isSpace(scalar) {
                if !word.isEmpty { words.append(word) }
                word = []
            } else {
                word.append(scalar)
            }
        }
        if !word.isEmpty { words.append(word) }
        var joined: [Unicode.Scalar] = []
        for (index, part) in words.enumerated() {
            if index > 0 { joined.append(" ") }
            joined.append(contentsOf: part)
        }
        return string(of: trimmed(Array(joined.prefix(limit))))
    }

    static func stripped(_ text: String) -> String {
        string(of: trimmed(Array(text.unicodeScalars)))
    }

    static func folded(_ text: String) -> String {
        text.folding(options: .caseInsensitive, locale: nil)
    }

    static func isDigits(_ text: String) -> Bool {
        !text.isEmpty && text.unicodeScalars.allSatisfy { scalar in
            scalar.properties.numericType == .decimal || scalar.properties.numericType == .digit
        }
    }

    private static func trimmed(_ scalars: [Unicode.Scalar]) -> ArraySlice<Unicode.Scalar> {
        var slice = scalars[...]
        while let first = slice.first, isSpace(first) { slice = slice.dropFirst() }
        while let last = slice.last, isSpace(last) { slice = slice.dropLast() }
        return slice
    }

    private static func string(of scalars: ArraySlice<Unicode.Scalar>) -> String {
        var view = String.UnicodeScalarView()
        view.append(contentsOf: scalars)
        return String(view)
    }
}

struct ScreenFrame {
    let bounds: [Int]?

    init(_ rect: [Int]?) {
        bounds = rect.flatMap { $0.count == 4 ? $0 : nil }
    }

    private static func sized(_ rect: [Int]?) -> [Int]? {
        guard let rect, rect.count == 4, rect[2] > 1, rect[3] > 1 else { return nil }
        return rect
    }

    private func touches(_ rect: [Int]) -> Bool {
        guard let bounds else { return true }
        return rect[0] < bounds[0] + bounds[2] && rect[0] + rect[2] > bounds[0]
            && rect[1] < bounds[1] + bounds[3] && rect[1] + rect[3] > bounds[1]
    }

    func shows(_ rect: [Int]?) -> Bool {
        Self.sized(rect).map(touches) ?? false
    }

    func hides(_ rect: [Int]?) -> Bool {
        Self.sized(rect).map { !touches($0) } ?? false
    }
}

private struct ScreenTree {
    let nodes: [RawNode]
    let children: [[Int]]
    let kinds: [String?]
    let labels: [String]
    let words: [String]
    let frame: ScreenFrame

    init(_ nodes: [RawNode]) {
        self.nodes = nodes
        var children = [[Int]](repeating: [], count: nodes.count)
        for (index, node) in nodes.enumerated() where node.parent >= 0 && node.parent < nodes.count {
            children[node.parent].append(index)
        }
        self.children = children
        kinds = nodes.map(ScreenPolicy.kind)
        labels = nodes.map { ScreenText.tidy(ScreenPolicy.first($0.title, $0.desc, $0.placeholder), 80) }
        words = nodes.map { ScreenText.tidy(ScreenPolicy.first($0.value, $0.title, $0.desc), 120) }
        frame = ScreenFrame(nodes.first?.rect)
    }

    func below(_ index: Int) -> [Int] {
        var out: [Int] = []
        var stack = Array(children[index].reversed())
        while let current = stack.popLast() {
            out.append(current)
            stack.append(contentsOf: children[current].reversed())
        }
        return out
    }

    func visible(_ index: Int) -> Bool { frame.shows(nodes[index].rect) }

    func isText(_ index: Int) -> Bool { ScreenPolicy.texts.contains(nodes[index].role) }

    func spoken(_ index: Int) -> [String] {
        below(index).filter { isText($0) && !words[$0].isEmpty }.map { words[$0] }
    }
}

enum ScreenPolicy {
    static let maxRows = 120
    static let maxTexts = 20
    static let maxSame = 3
    static let texts: Set<String> = ["AXStaticText", "AXHeading"]
    private static let buttons: Set<String> = ["AXButton", "AXDisclosureTriangle", "AXIncrementor", "AXColorWell"]
    private static let fields: Set<String> = ["AXTextField", "AXTextArea", "AXSecureTextField", "AXComboBox"]
    private static let checks: Set<String> = ["AXCheckBox", "AXRadioButton", "AXSwitch", "AXToggle"]
    private static let dropdowns: Set<String> = ["AXPopUpButton", "AXMenuButton"]
    private static let containers: Set<String> = ["AXRow", "AXCell"]
    private static let labels: Set<String> = ["AXStaticText", "AXHeading", "AXImage"]
    private static let pressable: Set<String> = ["button", "link", "tab", "menuitem", "checkbox", "dropdown"]
    private static let nameless: Set<String> = ["checkbox", "slider", "dropdown", "field", "search"]
    private static let valueless: Set<String> = ["text", "image", "link", "tab"]
    private static let tabNoise = try! NSRegularExpression(
        pattern: "\\s+-\\s+(High memory usage|Memory usage)(\\s+-\\s+[\\d.,]+\\s*[KMG]B)?", options: [.caseInsensitive]
    )
    private static let scheme = try! NSRegularExpression(pattern: "^https?://", options: [.caseInsensitive])

    static func first(_ options: String...) -> String {
        options.first { !$0.isEmpty } ?? ""
    }

    static func kind(_ node: RawNode) -> String? {
        let role = node.role
        if node.subrole == "AXSearchField" || role == "AXSearchField" { return "search" }
        if node.subrole == "AXTabButton" || role == "AXTab" { return "tab" }
        if buttons.contains(role) { return "button" }
        if role == "AXLink" { return "link" }
        if fields.contains(role) { return "field" }
        if checks.contains(role) { return "checkbox" }
        if dropdowns.contains(role) { return "dropdown" }
        if role == "AXMenuItem" { return "menuitem" }
        if role == "AXSlider" { return "slider" }
        if role == "AXImage" { return "image" }
        if texts.contains(role) { return "text" }
        if containers.contains(role) { return "row" }
        return nil
    }

    static func withoutTabNoise(_ text: String) -> String {
        replaced(tabNoise, in: text)
    }

    static func address(_ nodes: [RawNode]) -> String {
        guard let page = nodes.first(where: { $0.role == "AXWebArea" && !$0.url.isEmpty }) else { return "" }
        return replaced(scheme, in: page.url)
    }

    static func screen(window: String, nodes: [RawNode]) -> ScreenList {
        let tree = ScreenTree(nodes)
        var used = Set<Int>()
        let found = Array(thinned(controls(tree, &used)).prefix(maxRows))
        var loose: [ScreenRow] = []
        for index in nodes.indices where !used.contains(index) && tree.isText(index) && !tree.words[index].isEmpty && tree.visible(index) {
            loose.append(ScreenRow(role: "text", name: tree.words[index], value: "", focused: false, selected: false, node: index))
        }
        let room = max(0, min(maxTexts, maxRows - found.count))
        return ScreenList(window: withoutTabNoise(window), url: address(nodes), rows: found + thinned(loose).prefix(room))
    }

    private static func replaced(_ pattern: NSRegularExpression, in text: String) -> String {
        pattern.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: "")
    }

    private static func whole(_ number: Double) -> String {
        guard number.isFinite, abs(number) < 9e15 else { return "" }
        return String(Int(number.rounded(.toNearestOrEven)))
    }

    private static func slid(_ raw: String, _ node: RawNode) -> String {
        guard let number = Double(raw) else { return "" }
        if node.high > node.low {
            return whole(min(1.0, max(0.0, (number - node.low) / (node.high - node.low))) * 100)
        }
        return number >= 0 && number <= 1 && raw.contains(".") ? whole(number * 100) : whole(number)
    }

    private static func value(_ role: String, _ node: RawNode) -> String {
        let raw = ScreenText.stripped(node.value)
        if role == "checkbox" { return raw == "1" || raw == "true" ? "on" : "off" }
        if role == "slider" { return slid(raw, node) }
        if valueless.contains(role) { return "" }
        return ScreenText.tidy(raw, 80)
    }

    private static func caption(_ tree: ScreenTree, _ index: Int) -> Bool {
        let node = tree.nodes[index]
        return node.role == "AXTextField" && tree.labels[index].isEmpty && !node.focused
    }

    private static func row(_ tree: ScreenTree, _ index: Int, _ used: inout Set<Int>) -> ScreenRow? {
        var own: [Int] = []
        var parts: [String] = []
        var stack = Array(tree.children[index].reversed())
        while let current = stack.popLast() {
            let kind = tree.kinds[current]
            if kind == nil || kind == "row" {
                own.append(current)
                stack.append(contentsOf: tree.children[current].reversed())
            } else if kind == "image" {
                own.append(current)
            } else if (kind == "text" || caption(tree, current)) && !tree.words[current].isEmpty {
                own.append(current)
                parts.append(tree.words[current])
            }
        }
        guard let name = parts.first else { return nil }
        used.formUnion(own)
        return ScreenRow(
            role: "row", name: name, value: parts.dropFirst().prefix(3).joined(separator: ", "),
            focused: false, selected: tree.nodes[index].selected, node: index
        )
    }

    private static func borrowed(_ tree: ScreenTree, _ index: Int, _ used: inout Set<Int>) -> String {
        var current = index
        for _ in 0..<3 {
            let parent = tree.nodes[current].parent
            guard parent >= 0, let position = tree.children[parent].firstIndex(of: current) else { return "" }
            let siblings = tree.children[parent]
            for sibling in siblings[..<position].reversed() + siblings[(position + 1)...] {
                let candidates = [sibling] + tree.below(sibling)
                if candidates.contains(where: { tree.kinds[$0] != nil && tree.kinds[$0] != "text" && tree.kinds[$0] != "image" }) {
                    continue
                }
                for candidate in candidates where tree.isText(candidate) && !used.contains(candidate) && !tree.words[candidate].isEmpty {
                    used.insert(candidate)
                    return tree.words[candidate]
                }
            }
            current = parent
        }
        return ""
    }

    private static func named(_ tree: ScreenTree, _ index: Int, _ role: String, _ used: inout Set<Int>) -> String {
        var name = tree.labels[index]
        if name.isEmpty && nameless.contains(role) { name = borrowed(tree, index, &used) }
        if name.isEmpty && pressable.contains(role) {
            name = ScreenText.tidy(tree.spoken(index).prefix(2).joined(separator: " "), 80)
        }
        if name.isEmpty && (role == "field" || role == "search") { name = "Text" }
        return role == "tab" ? withoutTabNoise(name) : name
    }

    private static func swallowed(_ tree: ScreenTree, _ index: Int, _ role: String) -> [Int] {
        if role == "tab" { return tree.below(index) }
        if pressable.contains(role) { return tree.below(index).filter { labels.contains(tree.nodes[$0].role) } }
        return []
    }

    private static func controls(_ tree: ScreenTree, _ used: inout Set<Int>) -> [ScreenRow] {
        var rows: [ScreenRow] = []
        for index in tree.nodes.indices {
            let node = tree.nodes[index]
            if used.contains(index) || node.disabled || !tree.visible(index) { continue }
            guard let role = tree.kinds[index], role != "text", node.role != "AXWindow" else { continue }
            if role == "row" {
                if let found = row(tree, index, &used) { rows.append(found) }
                continue
            }
            var name = named(tree, index, role, &used)
            var shown = value(role, node)
            if role == "button" && (shown.hasPrefix("AX") || ScreenText.isDigits(shown)) { shown = "" }
            if name.isEmpty && role == "button" && !shown.isEmpty {
                name = shown
                shown = ""
            }
            if name.isEmpty { continue }
            let selected = node.selected || (role == "tab" && node.value == "1")
            rows.append(ScreenRow(role: role, name: name, value: shown, focused: node.focused, selected: selected, node: index))
            used.insert(index)
            used.formUnion(swallowed(tree, index, role))
        }
        return rows
    }

    private static func thinned(_ rows: [ScreenRow]) -> [ScreenRow] {
        var seen: [String: Int] = [:]
        var kept: [ScreenRow] = []
        var last = ""
        for row in rows {
            let key = "\(row.role) \(ScreenText.folded(row.name)) \(ScreenText.folded(row.value))"
            seen[key, default: 0] += 1
            if key != last && seen[key, default: 0] <= maxSame { kept.append(row) }
            last = key
        }
        return kept
    }
}