import AppKit
import ApplicationServices
import Carbon.HIToolbox
import IOKit.hidsystem
import Foundation

let syntheticMarker: Int64 = 0x4D_414E_474F

let keyCodes: [String: CGKeyCode] = {
    var codes: [String: CGKeyCode] = [
        "a": CGKeyCode(kVK_ANSI_A), "b": CGKeyCode(kVK_ANSI_B), "c": CGKeyCode(kVK_ANSI_C), "d": CGKeyCode(kVK_ANSI_D),
        "e": CGKeyCode(kVK_ANSI_E), "f": CGKeyCode(kVK_ANSI_F), "g": CGKeyCode(kVK_ANSI_G), "h": CGKeyCode(kVK_ANSI_H),
        "i": CGKeyCode(kVK_ANSI_I), "j": CGKeyCode(kVK_ANSI_J), "k": CGKeyCode(kVK_ANSI_K), "l": CGKeyCode(kVK_ANSI_L),
        "m": CGKeyCode(kVK_ANSI_M), "n": CGKeyCode(kVK_ANSI_N), "o": CGKeyCode(kVK_ANSI_O), "p": CGKeyCode(kVK_ANSI_P),
        "q": CGKeyCode(kVK_ANSI_Q), "r": CGKeyCode(kVK_ANSI_R), "s": CGKeyCode(kVK_ANSI_S), "t": CGKeyCode(kVK_ANSI_T),
        "u": CGKeyCode(kVK_ANSI_U), "v": CGKeyCode(kVK_ANSI_V), "w": CGKeyCode(kVK_ANSI_W), "x": CGKeyCode(kVK_ANSI_X),
        "y": CGKeyCode(kVK_ANSI_Y), "z": CGKeyCode(kVK_ANSI_Z), "0": CGKeyCode(kVK_ANSI_0), "1": CGKeyCode(kVK_ANSI_1),
        "2": CGKeyCode(kVK_ANSI_2), "3": CGKeyCode(kVK_ANSI_3), "4": CGKeyCode(kVK_ANSI_4), "5": CGKeyCode(kVK_ANSI_5),
        "6": CGKeyCode(kVK_ANSI_6), "7": CGKeyCode(kVK_ANSI_7), "8": CGKeyCode(kVK_ANSI_8), "9": CGKeyCode(kVK_ANSI_9),
        "return": CGKeyCode(kVK_Return), "enter": CGKeyCode(kVK_Return), "tab": CGKeyCode(kVK_Tab),
        "space": CGKeyCode(kVK_Space), "escape": CGKeyCode(kVK_Escape), "esc": CGKeyCode(kVK_Escape),
        "backspace": CGKeyCode(kVK_Delete), "delete": CGKeyCode(kVK_Delete), "forwarddelete": CGKeyCode(kVK_ForwardDelete),
        "up": CGKeyCode(kVK_UpArrow), "down": CGKeyCode(kVK_DownArrow), "left": CGKeyCode(kVK_LeftArrow),
        "right": CGKeyCode(kVK_RightArrow), "home": CGKeyCode(kVK_Home), "end": CGKeyCode(kVK_End),
        "pageup": CGKeyCode(kVK_PageUp), "pagedown": CGKeyCode(kVK_PageDown), "help": CGKeyCode(kVK_Help),
        "capslock": CGKeyCode(kVK_CapsLock),
        "[": CGKeyCode(kVK_ANSI_LeftBracket), "]": CGKeyCode(kVK_ANSI_RightBracket), ";": CGKeyCode(kVK_ANSI_Semicolon),
        "'": CGKeyCode(kVK_ANSI_Quote), "\\": CGKeyCode(kVK_ANSI_Backslash), "`": CGKeyCode(kVK_ANSI_Grave),
        ",": CGKeyCode(kVK_ANSI_Comma), ".": CGKeyCode(kVK_ANSI_Period), "/": CGKeyCode(kVK_ANSI_Slash),
        "-": CGKeyCode(kVK_ANSI_Minus), "=": CGKeyCode(kVK_ANSI_Equal),
        "keypad0": CGKeyCode(kVK_ANSI_Keypad0), "keypad1": CGKeyCode(kVK_ANSI_Keypad1), "keypad2": CGKeyCode(kVK_ANSI_Keypad2),
        "keypad3": CGKeyCode(kVK_ANSI_Keypad3), "keypad4": CGKeyCode(kVK_ANSI_Keypad4), "keypad5": CGKeyCode(kVK_ANSI_Keypad5),
        "keypad6": CGKeyCode(kVK_ANSI_Keypad6), "keypad7": CGKeyCode(kVK_ANSI_Keypad7), "keypad8": CGKeyCode(kVK_ANSI_Keypad8),
        "keypad9": CGKeyCode(kVK_ANSI_Keypad9), "keypadenter": CGKeyCode(kVK_ANSI_KeypadEnter),
        "keypad.": CGKeyCode(kVK_ANSI_KeypadDecimal), "keypad+": CGKeyCode(kVK_ANSI_KeypadPlus),
        "keypad-": CGKeyCode(kVK_ANSI_KeypadMinus), "keypad*": CGKeyCode(kVK_ANSI_KeypadMultiply),
        "keypad/": CGKeyCode(kVK_ANSI_KeypadDivide), "keypad=": CGKeyCode(kVK_ANSI_KeypadEquals),
        "keypadclear": CGKeyCode(kVK_ANSI_KeypadClear),
    ]
    let functionKeys = [
        kVK_F1, kVK_F2, kVK_F3, kVK_F4, kVK_F5, kVK_F6, kVK_F7, kVK_F8, kVK_F9, kVK_F10,
        kVK_F11, kVK_F12, kVK_F13, kVK_F14, kVK_F15, kVK_F16, kVK_F17, kVK_F18, kVK_F19, kVK_F20,
    ]
    for (index, code) in functionKeys.enumerated() { codes["f\(index + 1)"] = CGKeyCode(code) }
    return codes
}()

let mediaKeys: [String: Int32] = [
    "volumeup": NX_KEYTYPE_SOUND_UP, "volumedown": NX_KEYTYPE_SOUND_DOWN, "mute": NX_KEYTYPE_MUTE,
    "brightnessup": NX_KEYTYPE_BRIGHTNESS_UP, "brightnessdown": NX_KEYTYPE_BRIGHTNESS_DOWN,
    "playpause": NX_KEYTYPE_PLAY, "nexttrack": NX_KEYTYPE_NEXT, "previoustrack": NX_KEYTYPE_PREVIOUS,
    "fastforward": NX_KEYTYPE_FAST, "rewind": NX_KEYTYPE_REWIND,
    "keyboardlightup": NX_KEYTYPE_ILLUMINATION_UP, "keyboardlightdown": NX_KEYTYPE_ILLUMINATION_DOWN,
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
            var owner: AXUIElement?
            if let reference = action.object("element"), let id = reference.int("id"), id <= ocrBase {
                let element = try accessibility.element(id: id)
                if button == "left" && count == 1 && !Self.insideWebPage(element) && AXUIElementPerformAction(element, kAXPressAction as CFString) == .success {
                    return
                }
                owner = element
            }
            try await click(at: at, button: button, count: count, owner: owner)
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
        case "quit_app":
            quitApp(action.string("name") ?? "")
        case "volume":
            try await Levels.setVolume(action.int("percent") ?? 0)
        case "brightness":
            try await Levels.setBrightness(action.int("percent") ?? 0)
        default:
            throw HelperFailure.message("unknown action \(op)")
        }
    }

    private func click(at point: CGPoint, button: String, count: Int, owner: AXUIElement? = nil) async throws {
        let (down, up, mouse): (CGEventType, CGEventType, CGMouseButton) = switch button {
        case "right": (.rightMouseDown, .rightMouseUp, .right)
        case "middle": (.otherMouseDown, .otherMouseUp, .center)
        default: (.leftMouseDown, .leftMouseUp, .left)
        }
        if let owner, Self.raise(owner) { try await Task.sleep(nanoseconds: 120_000_000) }
        post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: mouse))
        try await Task.sleep(nanoseconds: 20_000_000)
        for click in 1...count {
            for type in [down, up] {
                let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: mouse)
                event?.setIntegerValueField(.mouseEventClickState, value: Int64(click))
                post(event)
                if type == down { try await Task.sleep(nanoseconds: 20_000_000) }
            }
            try await Task.sleep(nanoseconds: 30_000_000)
        }
    }

    private static func raise(_ element: AXUIElement) -> Bool {
        var pid: pid_t = 0
        guard AXUIElementGetPid(element, &pid) == .success,
              pid != ProcessInfo.processInfo.processIdentifier,
              pid != NSWorkspace.shared.frontmostApplication?.processIdentifier,
              let owner = NSRunningApplication(processIdentifier: pid)
        else { return false }
        return owner.activate()
    }

    private static func insideWebPage(_ element: AXUIElement) -> Bool {
        var current: AXUIElement? = element
        for _ in 0..<40 {
            guard let node = current else { return false }
            var role: CFTypeRef?
            AXUIElementCopyAttributeValue(node, kAXRoleAttribute as CFString, &role)
            if (role as? String) == "AXWebArea" { return true }
            var parent: CFTypeRef?
            guard AXUIElementCopyAttributeValue(node, kAXParentAttribute as CFString, &parent) == .success,
                  let next = parent, CFGetTypeID(next) == AXUIElementGetTypeID()
            else { return false }
            current = (next as! AXUIElement)
        }
        return false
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
            if Self.insideWebPage(element) || AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue) != .success {
                guard let node = accessibility.node(id: id) else { throw HelperFailure.stale(id) }
                try await click(at: CGPoint(x: node.rect.midX, y: node.rect.midY), button: "left", count: 1, owner: element)
            }
            try await Task.sleep(nanoseconds: 120_000_000)
            try hotkey(["cmd", "a"])
        }
        let paste = !secure && method != "keys"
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
        try await Task.sleep(nanoseconds: 250_000_000)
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
        guard let main = lowered.last(where: { !["cmd", "ctrl", "alt", "shift", "fn"].contains($0) }) else {
            throw HelperFailure.message("\(keys.joined(separator: "+")) has no key besides modifiers")
        }
        if let media = mediaKeys[main] {
            for keyDown in [true, false] {
                let event = NSEvent.otherEvent(
                    with: .systemDefined, location: .zero,
                    modifierFlags: NSEvent.ModifierFlags(rawValue: keyDown ? 0xa00 : 0xb00),
                    timestamp: 0, windowNumber: 0, context: nil, subtype: 8,
                    data1: Int((media << 16) | ((keyDown ? 0xa : 0xb) << 8)), data2: -1
                )
                post(event?.cgEvent)
            }
            return
        }
        guard let code = keyCodes[main] else {
            throw HelperFailure.message("unknown key \(main); use one of: \((Array(keyCodes.keys) + Array(mediaKeys.keys)).sorted().joined(separator: " "))")
        }
        let flags = modifierFlags(lowered)
        for keyDown in [true, false] {
            let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: keyDown)
            event?.flags = flags
            post(event)
        }
    }

    private func quitApp(_ name: String) {
        let wanted = name.lowercased()
        let own = ProcessInfo.processInfo.processIdentifier
        for running in NSWorkspace.shared.runningApplications where running.processIdentifier != own {
            let file = running.bundleURL?.deletingPathExtension().lastPathComponent
            let names = [running.localizedName, file, running.bundleIdentifier]
            if names.contains(where: { $0?.lowercased() == wanted }) { _ = running.terminate() }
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
        let open = Process()
        open.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        open.arguments = ["-a", url.path]
        try open.run()
        open.waitUntilExit()
        guard open.terminationStatus == 0 else { throw HelperFailure.message("Could not open \(name)") }
        let target = url.standardizedFileURL
        for _ in 0..<60 {
            if NSWorkspace.shared.frontmostApplication?.bundleURL?.standardizedFileURL == target { break }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
    }
}
