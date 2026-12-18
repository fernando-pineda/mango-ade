import ApplicationServices
import Foundation

struct WalkLimits {
    var nodes = 4000
    var depth = 48
    var seconds = 1.5
    var text = 160
}

struct Walk {
    let title: String
    let nodes: [RawNode]
    let elements: [AXUIElement]
    let rects: [CGRect?]
    let secure: [Bool]
    let truncated: Bool
}

struct ElementKey: Hashable {
    let element: AXUIElement

    static func == (lhs: ElementKey, rhs: ElementKey) -> Bool { CFEqual(lhs.element, rhs.element) }

    func hash(into hasher: inout Hasher) { hasher.combine(CFHash(element)) }
}

final class ScreenWalker {
    private static let names: [String] = [
        kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
        kAXValueAttribute, "AXPlaceholderValue", kAXPositionAttribute, kAXSizeAttribute,
        kAXEnabledAttribute, kAXFocusedAttribute, kAXSelectedAttribute, kAXChildrenAttribute,
        kAXURLAttribute, kAXMinValueAttribute, kAXMaxValueAttribute,
        kAXRowsAttribute, kAXVisibleRowsAttribute,
    ]

    private let limits: WalkLimits
    private let deadline: Date
    private var nodes: [RawNode] = []
    private var elements: [AXUIElement] = []
    private var rects: [CGRect?] = []
    private var secure: [Bool] = []
    private var truncated = false
    private var frame = ScreenFrame(nil)

    private init(limits: WalkLimits) {
        self.limits = limits
        deadline = Date().addingTimeInterval(limits.seconds)
    }

    static func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
        return value
    }

    static func element(_ value: AnyObject?) -> AXUIElement? {
        guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }

    static func window(of application: AXUIElement) -> AXUIElement? {
        if let focused = element(attribute(application, kAXFocusedWindowAttribute)) { return focused }
        if let main = element(attribute(application, kAXMainWindowAttribute)) { return main }
        return (attribute(application, kAXWindowsAttribute) as? [AXUIElement])?.first
    }

    static func front(pid: pid_t, limits: WalkLimits) -> Walk? {
        let application = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(application, 0.5)
        guard let window = window(of: application) else { return nil }
        return walk(window, limits: limits)
    }

    static func walk(_ root: AXUIElement, limits: WalkLimits) -> Walk {
        let walker = ScreenWalker(limits: limits)
        walker.visit(root, parent: -1, depth: 0)
        return Walk(
            title: text(attribute(root, kAXTitleAttribute), 200) ?? "",
            nodes: walker.nodes, elements: walker.elements, rects: walker.rects,
            secure: walker.secure, truncated: walker.truncated
        )
    }

    private static func text(_ value: AnyObject?, _ limit: Int) -> String? {
        guard let value else { return nil }
        if let string = value as? String { return string.isEmpty ? nil : String(string.prefix(limit)) }
        if let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() { return number.stringValue }
        if let number = value as? NSNumber { return number.boolValue ? "1" : "0" }
        if let url = value as? URL { return String(url.absoluteString.prefix(limit)) }
        return nil
    }

    private static func flag(_ value: AnyObject?) -> Bool? {
        (value as? NSNumber)?.boolValue
    }

    private static func point(_ value: AnyObject?) -> CGPoint? {
        guard let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        var point = CGPoint.zero
        return AXValueGetValue(value as! AXValue, .cgPoint, &point) ? point : nil
    }

    private static func size(_ value: AnyObject?) -> CGSize? {
        guard let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        var size = CGSize.zero
        return AXValueGetValue(value as! AXValue, .cgSize, &size) ? size : nil
    }

    private static func shown(_ children: AnyObject?, rows: AnyObject?, visible: AnyObject?) -> [AXUIElement] {
        guard let children = children as? [AXUIElement] else { return [] }
        guard let rows = rows as? [AXUIElement], let visible = visible as? [AXUIElement],
              !visible.isEmpty, visible.count < rows.count
        else { return children }
        let kept = Set(visible.map { ElementKey(element: $0) })
        let hidden = Set(rows.map { ElementKey(element: $0) }).subtracting(kept)
        return children.filter { !hidden.contains(ElementKey(element: $0)) }
    }

    private static func whole(_ rect: CGRect) -> [Int]? {
        let parts = [rect.origin.x, rect.origin.y, rect.width, rect.height]
        guard parts.allSatisfy({ $0.isFinite && abs($0) < 1e9 }) else { return nil }
        return parts.map { Int($0) }
    }

    private func visit(_ element: AXUIElement, parent: Int, depth: Int) {
        guard nodes.count < limits.nodes, depth <= limits.depth, Date() < deadline else {
            truncated = true
            return
        }
        var values: CFArray?
        guard AXUIElementCopyMultipleAttributeValues(
            element, Self.names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &values
        ) == .success, let list = values as? [AnyObject], list.count == Self.names.count else { return }
        let item: (Int) -> AnyObject? = { index in
            let value = list[index]
            if CFGetTypeID(value) == AXValueGetTypeID(), AXValueGetType(value as! AXValue) == .axError { return nil }
            return value
        }
        var node = RawNode()
        node.parent = parent
        node.role = Self.text(item(0), 60) ?? ""
        node.subrole = Self.text(item(1), 60) ?? ""
        let hidden = node.role == "AXSecureTextField" || node.subrole == "AXSecureTextField"
        node.title = Self.text(item(2), limits.text) ?? ""
        node.desc = Self.text(item(3), limits.text) ?? ""
        node.value = hidden ? "" : Self.text(item(4), limits.text) ?? ""
        node.placeholder = Self.text(item(5), limits.text) ?? ""
        var rect: CGRect?
        if let origin = Self.point(item(6)), let extent = Self.size(item(7)) {
            rect = CGRect(origin: origin, size: extent)
            node.rect = Self.whole(CGRect(origin: origin, size: extent))
        }
        node.disabled = Self.flag(item(8)) == false
        node.focused = Self.flag(item(9)) == true
        node.selected = Self.flag(item(10)) == true
        if node.role == "AXWebArea" { node.url = Self.text(item(12), 400) ?? "" }
        if node.role == "AXSlider" {
            node.low = (item(13) as? NSNumber)?.doubleValue ?? 0
            node.high = (item(14) as? NSNumber)?.doubleValue ?? 0
        }
        if parent < 0 {
            frame = ScreenFrame(node.rect)
        } else if frame.hides(node.rect) {
            return
        }
        let index = nodes.count
        nodes.append(node)
        elements.append(element)
        rects.append(rect)
        secure.append(hidden)
        for child in Self.shown(item(11), rows: item(15), visible: item(16)) {
            visit(child, parent: index, depth: depth + 1)
        }
    }
}