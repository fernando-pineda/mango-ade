import AppKit
import ApplicationServices
import Foundation

let ocrBase = 9000

private let interactiveRoles: Set<String> = [
    "AXButton", "AXLink", "AXTextField", "AXSecureTextField", "AXTextArea", "AXCheckBox",
    "AXRadioButton", "AXPopUpButton", "AXComboBox", "AXMenuItem", "AXMenuButton", "AXTab",
    "AXSlider", "AXSearchField", "AXDisclosureTriangle", "AXIncrementor", "AXColorWell",
]

private let manualAccessibilityApps: Set<String> = [
    "com.google.Chrome", "company.thebrowser.Browser", "com.tinyspeck.slackmacgap",
    "com.microsoft.VSCode", "notion.id", "com.hnc.Discord", "com.brave.Browser",
    "com.microsoft.edgemac", "com.figma.Desktop", "com.linear", "md.obsidian",
]

private let attributes: [String] = [
    kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
    kAXValueAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXEnabledAttribute,
    kAXChildrenAttribute, "AXPlaceholderValue",
]

private let notifications: [String] = [
    kAXFocusedUIElementChangedNotification, kAXWindowCreatedNotification,
    kAXValueChangedNotification, kAXLayoutChangedNotification,
    kAXUIElementDestroyedNotification, kAXFocusedWindowChangedNotification,
    kAXTitleChangedNotification, kAXMainWindowChangedNotification,
]

struct ElementKey: Hashable {
    let element: AXUIElement

    static func == (lhs: ElementKey, rhs: ElementKey) -> Bool { CFEqual(lhs.element, rhs.element) }

    func hash(into hasher: inout Hasher) { hasher.combine(CFHash(element)) }
}

struct Node: Equatable {
    let id: Int
    let role: String
    let label: String
    let value: String?
    let rect: CGRect
    let secure: Bool
    let enabled: Bool
    let focused: Bool

    var wire: JSON {
        var object: JSON = [
            "id": id, "role": role, "label": label, "rect": wireRect(rect), "secure": secure, "enabled": enabled,
        ]
        if let value { object["value"] = value }
        if focused { object["focused"] = true }
        return object
    }
}

private func observerCallback(_ observer: AXObserver, _ element: AXUIElement, _ notification: CFString, _ refcon: UnsafeMutableRawPointer?) {
    guard let refcon else { return }
    Unmanaged<Accessibility>.fromOpaque(refcon).takeUnretainedValue().markDirty()
}

final class Accessibility {
    private var ids: [ElementKey: Int] = [:]
    private var elements: [Int: AXUIElement] = [:]
    private var nextId = 1
    private var counter = 0
    private var nodes: [Node] = []
    private var token = ""
    private var app = ""
    private var windowId: Int?
    private var windowTitle: String?
    private var url: String?
    private var dirty = true
    private var changed = false
    private var observer: AXObserver?
    private var observedPid: pid_t = 0
    private var manual: Set<pid_t> = []

    init() {
        NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
        ) { [weak self] _ in
            self?.markDirty()
        }
    }

    func markDirty() {
        dirty = true
        changed = true
    }

    func armChangeWatch() { changed = false }

    func consumeChange() -> Bool {
        let value = changed
        changed = false
        return value
    }

    private func observe(_ pid: pid_t) {
        guard pid != observedPid else { return }
        if let observer {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .defaultMode)
        }
        observer = nil
        observedPid = pid
        var created: AXObserver?
        guard AXObserverCreate(pid, observerCallback, &created) == .success, let created else { return }
        let application = AXUIElementCreateApplication(pid)
        let refcon = Unmanaged.passUnretained(self).toOpaque()
        for name in notifications {
            AXObserverAddNotification(created, application, name as CFString, refcon)
        }
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(created), .defaultMode)
        observer = created
    }

    private func enableManualAccessibility(_ running: NSRunningApplication, _ application: AXUIElement) {
        guard !manual.contains(running.processIdentifier) else { return }
        manual.insert(running.processIdentifier)
        let electron = running.bundleURL?.appendingPathComponent("Contents/Frameworks/Electron Framework.framework")
        let isElectron = electron.map { FileManager.default.fileExists(atPath: $0.path) } ?? false
        if isElectron || manualAccessibilityApps.contains(running.bundleIdentifier ?? "") {
            AXUIElementSetAttributeValue(application, "AXManualAccessibility" as CFString, kCFBooleanTrue)
            AXUIElementSetAttributeValue(application, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
        }
    }

    private func identify(_ element: AXUIElement) -> Int {
        let key = ElementKey(element: element)
        if let id = ids[key] { return id }
        let id = nextId
        nextId += 1
        ids[key] = id
        elements[id] = element
        return id
    }

    func element(id: Int) throws -> AXUIElement {
        if dirty { _ = try refresh(maxElements: 150, ocr: { [] }) }
        guard nodes.contains(where: { $0.id == id }), let element = elements[id] else {
            throw HelperFailure.stale(id)
        }
        var role: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &role) == .success else {
            throw HelperFailure.stale(id)
        }
        return element
    }

    func node(id: Int) -> Node? { nodes.first { $0.id == id } }

    func snapshot(maxElements: Int, since: String?, ocr: () -> [(String, CGRect)]) throws -> JSON {
        let previousToken = token
        let previous = nodes
        if dirty || nodes.isEmpty { _ = try refresh(maxElements: maxElements, ocr: ocr) }
        var object: JSON = ["token": token, "app": app]
        if let windowId { object["window_id"] = windowId }
        if let windowTitle, !windowTitle.isEmpty { object["window"] = windowTitle }
        if let url { object["url"] = url }
        guard let since, since == previousToken else {
            object["full"] = nodes.map(\.wire)
            return object
        }
        let before = Dictionary(previous.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let after = Dictionary(nodes.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        object["base"] = since
        object["+"] = nodes.filter { before[$0.id] == nil }.map(\.wire)
        object["-"] = previous.filter { after[$0.id] == nil }.map(\.id)
        object["~"] = nodes.filter { node in before[node.id].map { $0 != node } ?? false }.map(\.wire)
        return object
    }

    private func refresh(maxElements: Int, ocr: () -> [(String, CGRect)]) throws -> Bool {
        guard AXIsProcessTrusted() else { throw HelperFailure.permission("accessibility") }
        guard let running = NSWorkspace.shared.frontmostApplication else { return false }
        let pid = running.processIdentifier
        let application = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(application, 0.3)
        enableManualAccessibility(running, application)
        observe(pid)
        app = running.localizedName ?? running.bundleIdentifier ?? ""
        windowId = frontWindow(pid)
        var collected: [Node] = []
        var queue: [AXUIElement] = []
        var focusedValue: CFTypeRef?
        var focusedElement: AXUIElement?
        if AXUIElementCopyAttributeValue(application, kAXFocusedUIElementAttribute as CFString, &focusedValue) == .success,
           let value = focusedValue, CFGetTypeID(value) == AXUIElementGetTypeID() {
            focusedElement = (value as! AXUIElement)
        }
        var focused: CFTypeRef?
        var viewport: CGRect?
        windowTitle = nil
        url = nil
        if AXUIElementCopyAttributeValue(application, kAXFocusedWindowAttribute as CFString, &focused) == .success,
           let window = focused, CFGetTypeID(window) == AXUIElementGetTypeID() {
            let window = window as! AXUIElement
            var title: CFTypeRef?
            if AXUIElementCopyAttributeValue(window, kAXTitleAttribute as CFString, &title) == .success {
                windowTitle = title.flatMap { string($0) }.map { String($0.prefix(120)) }
            }
            var origin: CFTypeRef?
            var extent: CFTypeRef?
            if AXUIElementCopyAttributeValue(window, kAXPositionAttribute as CFString, &origin) == .success,
               AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &extent) == .success,
               let origin, let extent, let position = point(origin), let size = size(extent) {
                viewport = CGRect(origin: position, size: size)
            }
            queue.append(window)
        } else {
            queue.append(application)
        }
        var visited = 0
        while !queue.isEmpty && collected.count < maxElements && visited < 5000 {
            let element = queue.removeFirst()
            visited += 1
            var values: CFArray?
            guard AXUIElementCopyMultipleAttributeValues(element, attributes as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &values) == .success,
                  let list = values as? [AnyObject], list.count == attributes.count
            else { continue }
            let role = string(list[0]) ?? ""
            let subrole = string(list[1]) ?? ""
            if let children = list[8] as? [AXUIElement] {
                queue.append(contentsOf: children)
            }
            if url == nil && role == "AXWebArea" {
                var address: CFTypeRef?
                if AXUIElementCopyAttributeValue(element, "AXURL" as CFString, &address) == .success {
                    url = (address as? URL)?.absoluteString ?? address.flatMap { string($0) }
                }
            }
            guard interactiveRoles.contains(role) || interactiveRoles.contains(subrole) else { continue }
            guard let position = point(list[5]), let size = size(list[6]), size.width > 1, size.height > 1 else { continue }
            if let viewport, !viewport.intersects(CGRect(origin: position, size: size)) { continue }
            let secure = role == "AXSecureTextField" || subrole == "AXSecureTextField"
            let label = [string(list[2]), string(list[3]), string(list[9])]
                .compactMap { $0 }
                .first { !$0.isEmpty } ?? ""
            let value = secure ? nil : string(list[4]).map { String($0.prefix(80)) }
            collected.append(Node(
                id: identify(element),
                role: role,
                label: String(label.prefix(80)),
                value: value,
                rect: CGRect(origin: position, size: size),
                secure: secure,
                enabled: (list[7] as? Bool) ?? true,
                focused: focusedElement.map { CFEqual($0, element) } ?? false
            ))
        }
        if collected.count < 5 {
            for (index, hit) in ocr().prefix(maxElements - collected.count).enumerated() {
                collected.append(Node(
                    id: ocrBase + index + 1, role: "OCRText", label: String(hit.0.prefix(80)),
                    value: nil, rect: hit.1, secure: false, enabled: true, focused: false
                ))
            }
        }
        let live = Set(collected.map(\.id))
        ids = ids.filter { live.contains($0.value) }
        elements = elements.filter { live.contains($0.key) }
        dirty = false
        if collected != nodes || token.isEmpty {
            counter += 1
            token = "s\(counter)"
            nodes = collected
            return true
        }
        return false
    }

    private func frontWindow(_ pid: pid_t) -> Int? {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return nil
        }
        return list.first {
            ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0
        }?[kCGWindowNumber as String] as? Int
    }

    private func string(_ value: AnyObject) -> String? {
        if let text = value as? String { return text }
        if let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() { return number.stringValue }
        return nil
    }

    private func point(_ value: AnyObject) -> CGPoint? {
        guard CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        var point = CGPoint.zero
        return AXValueGetValue(value as! AXValue, .cgPoint, &point) ? point : nil
    }

    private func size(_ value: AnyObject) -> CGSize? {
        guard CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        var size = CGSize.zero
        return AXValueGetValue(value as! AXValue, .cgSize, &size) ? size : nil
    }

    func focusedIsSecure() -> Bool {
        let system = AXUIElementCreateSystemWide()
        var focused: CFTypeRef?
        guard AXUIElementCopyAttributeValue(system, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
              let element = focused, CFGetTypeID(element) == AXUIElementGetTypeID()
        else { return false }
        var role: CFTypeRef?
        var subrole: CFTypeRef?
        AXUIElementCopyAttributeValue(element as! AXUIElement, kAXRoleAttribute as CFString, &role)
        AXUIElementCopyAttributeValue(element as! AXUIElement, kAXSubroleAttribute as CFString, &subrole)
        return (role as? String) == "AXSecureTextField" || (subrole as? String) == "AXSecureTextField"
    }

    func focusedIsTextInput() -> Bool {
        let system = AXUIElementCreateSystemWide()
        var focused: CFTypeRef?
        guard AXUIElementCopyAttributeValue(system, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
              let element = focused, CFGetTypeID(element) == AXUIElementGetTypeID()
        else { return false }
        var role: CFTypeRef?
        AXUIElementCopyAttributeValue(element as! AXUIElement, kAXRoleAttribute as CFString, &role)
        return ["AXTextField", "AXTextArea", "AXSecureTextField", "AXComboBox", "AXSearchField"].contains(role as? String ?? "")
    }

    func menuItem(path: [String]) throws -> AXUIElement {
        guard let running = NSWorkspace.shared.frontmostApplication else { throw HelperFailure.message("no frontmost app") }
        var current: AXUIElement = AXUIElementCreateApplication(running.processIdentifier)
        var bar: CFTypeRef?
        guard AXUIElementCopyAttributeValue(current, kAXMenuBarAttribute as CFString, &bar) == .success,
              let menuBar = bar, CFGetTypeID(menuBar) == AXUIElementGetTypeID()
        else { throw HelperFailure.message("\(running.localizedName ?? "The app") has no menu bar") }
        current = menuBar as! AXUIElement
        for title in path {
            guard let match = descendants(of: current).first(where: { child in
                var value: CFTypeRef?
                AXUIElementCopyAttributeValue(child, kAXTitleAttribute as CFString, &value)
                return (value as? String)?.caseInsensitiveCompare(title) == .orderedSame
            }) else { throw HelperFailure.message("menu item \(title) not found") }
            current = match
        }
        return current
    }

    private func descendants(of element: AXUIElement) -> [AXUIElement] {
        var children: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &children) == .success,
              let list = children as? [AXUIElement]
        else { return [] }
        return list.flatMap { child -> [AXUIElement] in
            var role: CFTypeRef?
            AXUIElementCopyAttributeValue(child, kAXRoleAttribute as CFString, &role)
            return (role as? String) == "AXMenu" ? descendants(of: child) : [child]
        }
    }
}
