import AppKit
import ApplicationServices
import Foundation

let ocrBase = 9000

private let fewRows = 5
private let moved: CGFloat = 4

private let manualAccessibilityApps: Set<String> = [
    "com.google.Chrome", "company.thebrowser.Browser", "company.thebrowser.dia", "com.tinyspeck.slackmacgap",
    "com.microsoft.VSCode", "notion.id", "com.hnc.Discord", "com.brave.Browser",
    "com.microsoft.edgemac", "com.figma.Desktop", "com.linear", "md.obsidian",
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
    let selected: Bool

    var wire: JSON {
        var object: JSON = [
            "id": id, "role": role, "label": label, "rect": wireRect(rect), "secure": secure, "enabled": enabled,
        ]
        if let value { object["value"] = value }
        if focused { object["focused"] = true }
        if selected { object["selected"] = true }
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
    private var lastId = 0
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
        repeat { lastId = lastId % (ocrBase - 1) + 1 } while elements[lastId] != nil
        ids[key] = lastId
        elements[lastId] = element
        return lastId
    }

    private func frame(of element: AXUIElement) -> CGRect? {
        guard let origin = ScreenWalker.attribute(element, kAXPositionAttribute).flatMap(point),
              let extent = ScreenWalker.attribute(element, kAXSizeAttribute).flatMap(size)
        else { return nil }
        return CGRect(origin: origin, size: extent)
    }

    func element(id: Int) throws -> AXUIElement {
        guard let element = elements[id], let seen = node(id: id), let now = frame(of: element),
              abs(now.midX - seen.rect.midX) < moved, abs(now.midY - seen.rect.midY) < moved
        else { throw HelperFailure.stale(id) }
        return element
    }

    func node(id: Int) -> Node? { nodes.first { $0.id == id } }

    func snapshot(maxElements: Int, ocr: () -> [(String, CGRect)]) throws -> JSON {
        if dirty || nodes.isEmpty { try refresh(maxElements: maxElements, ocr: ocr) }
        var object: JSON = ["token": token, "app": app, "full": nodes.map(\.wire)]
        if let windowId { object["window_id"] = windowId }
        if let windowTitle { object["window"] = windowTitle }
        if let url { object["url"] = url }
        return object
    }

    private func rows(_ pid: pid_t, _ limit: Int) -> [Node] {
        guard let walk = ScreenWalker.front(pid: pid, limits: WalkLimits()) else { return [] }
        let screen = ScreenPolicy.screen(window: walk.title, nodes: walk.nodes)
        windowTitle = screen.window.isEmpty ? nil : screen.window
        url = screen.url.isEmpty ? nil : screen.url
        return screen.rows.prefix(limit).map { row in
            Node(
                id: identify(walk.elements[row.node]),
                role: row.role,
                label: row.name,
                value: row.value.isEmpty ? nil : row.value,
                rect: walk.rects[row.node] ?? .zero,
                secure: walk.secure[row.node],
                enabled: true,
                focused: row.focused,
                selected: row.selected
            )
        }
    }

    private func refresh(maxElements: Int, ocr: () -> [(String, CGRect)]) throws {
        guard AXIsProcessTrusted() else { throw HelperFailure.permission("accessibility") }
        guard let running = NSWorkspace.shared.frontmostApplication else { return }
        let pid = running.processIdentifier
        enableManualAccessibility(running, AXUIElementCreateApplication(pid))
        observe(pid)
        app = running.localizedName ?? running.bundleIdentifier ?? ""
        windowId = frontWindow(pid)
        windowTitle = nil
        url = nil
        var collected = rows(pid, maxElements)
        if collected.count < fewRows {
            for (index, hit) in ocr().prefix(maxElements - collected.count).enumerated() {
                collected.append(Node(
                    id: ocrBase + index + 1, role: "text", label: String(hit.0.prefix(80)),
                    value: nil, rect: hit.1, secure: false, enabled: true, focused: false, selected: false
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
        }
    }

    private func frontWindow(_ pid: pid_t) -> Int? {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return nil
        }
        return list.first {
            ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0
        }?[kCGWindowNumber as String] as? Int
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