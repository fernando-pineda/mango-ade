import AppKit
import ApplicationServices
import Carbon.HIToolbox
import Foundation

let syntheticMarker: Int64 = 0x4D_414E_474F

let keyCodes: [String: CGKeyCode] = [
    "a": CGKeyCode(kVK_ANSI_A), "b": CGKeyCode(kVK_ANSI_B), "c": CGKeyCode(kVK_ANSI_C), "d": CGKeyCode(kVK_ANSI_D),
    "e": CGKeyCode(kVK_ANSI_E), "f": CGKeyCode(kVK_ANSI_F), "g": CGKeyCode(kVK_ANSI_G), "h": CGKeyCode(kVK_ANSI_H),
    "i": CGKeyCode(kVK_ANSI_I), "j": CGKeyCode(kVK_ANSI_J), "k": CGKeyCode(kVK_ANSI_K), "l": CGKeyCode(kVK_ANSI_L),
    "m": CGKeyCode(kVK_ANSI_M), "n": CGKeyCode(kVK_ANSI_N), "o": CGKeyCode(kVK_ANSI_O), "p": CGKeyCode(kVK_ANSI_P),
    "q": CGKeyCode(kVK_ANSI_Q), "r": CGKeyCode(kVK_ANSI_R), "s": CGKeyCode(kVK_ANSI_S), "t": CGKeyCode(kVK_ANSI_T),
    "u": CGKeyCode(kVK_ANSI_U), "v": CGKeyCode(kVK_ANSI_V), "w": CGKeyCode(kVK_ANSI_W), "x": CGKeyCode(kVK_ANSI_X),
    "y": CGKeyCode(kVK_ANSI_Y), "z": CGKeyCode(kVK_ANSI_Z), "0": CGKeyCode(kVK_ANSI_0), "1": CGKeyCode(kVK_ANSI_1),
    "2": CGKeyCode(kVK_ANSI_2), "3": CGKeyCode(kVK_ANSI_3), "4": CGKeyCode(kVK_ANSI_4), "5": CGKeyCode(kVK_ANSI_5),
    "6": CGKeyCode(kVK_ANSI_6), "7": CGKeyCode(kVK_ANSI_7), "8": CGKeyCode(kVK_ANSI_8), "9": CGKeyCode(kVK_ANSI_9),
    "enter": CGKeyCode(kVK_Return), "return": CGKeyCode(kVK_Return), "tab": CGKeyCode(kVK_Tab),
    "space": CGKeyCode(kVK_Space), "escape": CGKeyCode(kVK_Escape), "backspace": CGKeyCode(kVK_Delete),
    "delete": CGKeyCode(kVK_Delete), "forwarddelete": CGKeyCode(kVK_ForwardDelete), "up": CGKeyCode(kVK_UpArrow),
    "down": CGKeyCode(kVK_DownArrow), "left": CGKeyCode(kVK_LeftArrow), "right": CGKeyCode(kVK_RightArrow),
    "home": CGKeyCode(kVK_Home), "end": CGKeyCode(kVK_End), "pageup": CGKeyCode(kVK_PageUp),
    "pagedown": CGKeyCode(kVK_PageDown), "[": CGKeyCode(kVK_ANSI_LeftBracket), "]": CGKeyCode(kVK_ANSI_RightBracket),
    ",": CGKeyCode(kVK_ANSI_Comma), ".": CGKeyCode(kVK_ANSI_Period), "/": CGKeyCode(kVK_ANSI_Slash),
    "-": CGKeyCode(kVK_ANSI_Minus), "=": CGKeyCode(kVK_ANSI_Equal), "f5": CGKeyCode(kVK_F5),
]

func modifierFlags(_ keys: [String]) -> CGEventFlags {
    var flags: CGEventFlags = []
    for key in keys {
        switch key {
        case "cmd": flags.insert(.maskCommand)
        case "ctrl": flags.insert(.maskControl)
        case "alt": flags.insert(.maskAlternate)
        case "shift": flags.insert(.maskShift)
        case "fn": flags.insert(.maskSecondaryFn)
        default: break
        }
    }
    return flags
}

final class Input {
    private let accessibility: Accessibility
    private let source = CGEventSource(stateID: .hidSystemState)

    init(accessibility: Accessibility) {
        self.accessibility = accessibility
    }

    private func post(_ event: CGEvent?) {
        guard let event else { return }
        event.setIntegerValueField(.eventSourceUserData, value: syntheticMarker)
        event.post(tap: .cghidEventTap)
    }

    func execute(_ action: JSON) async throws {
        guard AXIsProcessTrusted() else { throw HelperFailure.permission("accessibility") }
        let op = action.string("op") ?? ""
        switch op {
        case "click":
            guard let at = action.point("at") else { throw HelperFailure.message("click needs a point") }
            let count = max(1, action.int("count") ?? 1)
            let button = action.string("button") ?? "left"
            if let reference = action.object("element"), let id = reference.int("id"), id <= ocrBase {
                let element = try accessibility.element(id: id)
                if button == "left" && count == 1 && AXUIElementPerformAction(element, kAXPressAction as CFString) == .success {
                    return
                }
            }
            try await click(at: at, button: button, count: count)
        case "move":
            guard let at = action.point("at") else { throw HelperFailure.message("move needs a point") }
            post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: at, mouseButton: .left))
        case "drag":
            guard let from = action.point("from"), let to = action.point("to") else { throw HelperFailure.message("drag needs two points") }
            post(CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: from, mouseButton: .left))
            for step in 1...12 {
                let t = CGFloat(step) / 12
                let point = CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t)
                post(CGEvent(mouseEventSource: source, mouseType: .leftMouseDragged, mouseCursorPosition: point, mouseButton: .left))
                try await Task.sleep(nanoseconds: 8_000_000)
            }
            post(CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: to, mouseButton: .left))
        case "scroll":
            if let at = action.point("at") {
                post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: at, mouseButton: .left))
            }
            let dy = Int32(-(action.double("dy") ?? 0) * 3)
            let dx = Int32(-(action.double("dx") ?? 0) * 3)
            post(CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0))
        case "type":
            try await type(action.string("text") ?? "", method: action.string("method") ?? "auto", reference: action.object("element"))
        case "hotkey":
            try hotkey(action.strings("keys"))
        case "open_app":
            try await openApp(action.string("name") ?? "")
        case "open_url":
            guard let url = URL(string: action.string("url") ?? ""), let scheme = url.scheme,
                  ["http", "https", "mailto"].contains(scheme.lowercased())
            else { throw HelperFailure.message("only http, https and mailto links open") }
            NSWorkspace.shared.open(url)
        case "menu":
            let item = try accessibility.menuItem(path: action.strings("path"))
            let result = AXUIElementPerformAction(item, kAXPressAction as CFString)
            guard result == .success else { throw HelperFailure.message("menu item did not respond (\(result.rawValue))") }
        default:
            throw HelperFailure.message("unknown action \(op)")
        }
    }

    private func click(at point: CGPoint, button: String, count: Int) async throws {
        let (down, up, mouse): (CGEventType, CGEventType, CGMouseButton) = switch button {
        case "right": (.rightMouseDown, .rightMouseUp, .right)
        case "middle": (.otherMouseDown, .otherMouseUp, .center)
        default: (.leftMouseDown, .leftMouseUp, .left)
        }
        post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: mouse))
        for click in 1...count {
            for type in [down, up] {
                let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: mouse)
                event?.setIntegerValueField(.mouseEventClickState, value: Int64(click))
                post(event)
            }
            try await Task.sleep(nanoseconds: 30_000_000)
        }
    }

    private func type(_ text: String, method: String, reference: JSON?) async throws {
        var secure = accessibility.focusedIsSecure()
        if let reference, let id = reference.int("id"), id > ocrBase {
            guard let node = accessibility.node(id: id) else { throw HelperFailure.stale(id) }
            try await click(at: CGPoint(x: node.rect.midX, y: node.rect.midY), button: "left", count: 1)
            try await Task.sleep(nanoseconds: 80_000_000)
            secure = accessibility.focusedIsSecure()
        } else if let reference, let id = reference.int("id") {
            let element = try accessibility.element(id: id)
            secure = accessibility.node(id: id)?.secure ?? false
            var settable: DarwinBoolean = false
            if !secure,
               AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &settable) == .success,
               settable.boolValue,
               AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, text as CFTypeRef) == .success {
                return
            }
            let focused = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            guard focused == .success else {
                throw HelperFailure.message("could not focus the field before typing")
            }
        }
        let paste = !secure && (method == "paste" || (method == "auto" && (text.count > 24 || text.unicodeScalars.contains { !$0.isASCII })))
        if paste {
            try await pasteText(text)
        } else {
            for character in text {
                let utf16 = Array(String(character).utf16)
                for keyDown in [true, false] {
                    let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: keyDown)
                    event?.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: utf16)
                    post(event)
                }
            }
        }
    }

    private func pasteText(_ text: String) async throws {
        let board = NSPasteboard.general
        let saved: [[(NSPasteboard.PasteboardType, Data)]] = (board.pasteboardItems ?? []).map { item in
            item.types.compactMap { type in item.data(forType: type).map { (type, $0) } }
        }
        board.clearContents()
        board.setString(text, forType: .string)
        try hotkey(["cmd", "v"])
        try await Task.sleep(nanoseconds: 120_000_000)
        board.clearContents()
        let restored = saved.map { entries -> NSPasteboardItem in
            let item = NSPasteboardItem()
            for (type, data) in entries { item.setData(data, forType: type) }
            return item
        }
        if !restored.isEmpty { board.writeObjects(restored) }
    }

    func hotkey(_ keys: [String]) throws {
        let lowered = keys.map { $0.lowercased() }
        guard let main = lowered.last(where: { !["cmd", "ctrl", "alt", "shift", "fn"].contains($0) }),
              let code = keyCodes[main]
        else { throw HelperFailure.message("unknown key in \(keys.joined(separator: "+"))") }
        let flags = modifierFlags(lowered)
        for keyDown in [true, false] {
            let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: keyDown)
            event?.flags = flags
            post(event)
        }
    }

    private func openApp(_ name: String) async throws {
        guard !name.isEmpty, !name.contains("/"), !name.contains("..") else {
            throw HelperFailure.message("\(name) is not an app name")
        }
        let workspace = NSWorkspace.shared
        let candidates = [
            workspace.urlForApplication(withBundleIdentifier: name),
            URL(fileURLWithPath: "/Applications/\(name).app"),
            URL(fileURLWithPath: "/System/Applications/\(name).app"),
            URL(fileURLWithPath: "/System/Applications/Utilities/\(name).app"),
        ].compactMap { $0 }
        guard let url = candidates.first(where: { FileManager.default.fileExists(atPath: $0.path) }) else {
            throw HelperFailure.message("\(name) is not installed")
        }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        _ = try await workspace.openApplication(at: url, configuration: configuration)
    }
}
