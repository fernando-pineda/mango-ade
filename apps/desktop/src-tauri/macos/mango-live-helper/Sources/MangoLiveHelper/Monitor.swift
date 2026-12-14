import AppKit
import Carbon
import Foundation

private func tapCallback(_ proxy: CGEventTapProxy, _ type: CGEventType, _ event: CGEvent, _ refcon: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? {
    if let refcon {
        Unmanaged<Monitor>.fromOpaque(refcon).takeUnretainedValue().observe(type, event)
    }
    return Unmanaged.passUnretained(event)
}

private func hotkeyCallback(_ call: EventHandlerCallRef?, _ event: EventRef?, _ refcon: UnsafeMutableRawPointer?) -> OSStatus {
    Wire.shared.event("hotkey")
    return noErr
}

final class Monitor {
    private let accessibility: Accessibility
    private var tap: CFMachPort?
    private var hotkey: EventHotKeyRef?
    private var handlerInstalled = false
    private var lastEscape: Date?
    private var anchor: CGPoint?
    private var session = false
    private var retry: Timer?
    private var warned = false
    var agentActive = false {
        didSet { anchor = nil }
    }

    func setAgent(_ active: Bool) {
        session = active
        agentActive = active
        if tap == nil { start() }
    }

    init(accessibility: Accessibility) {
        self.accessibility = accessibility
    }

    func start() {
        guard tap == nil else { return }
        let types: [CGEventType] = [.mouseMoved, .leftMouseDown, .rightMouseDown, .leftMouseDragged, .scrollWheel, .keyDown]
        let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << CGEventMask($1.rawValue)) }
        let refcon = Unmanaged.passUnretained(self).toOpaque()
        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
            eventsOfInterest: mask, callback: tapCallback, userInfo: refcon
        ) else {
            if !warned {
                warned = true
                Wire.shared.event("error", ["message": "Mouse takeover and the Esc kill switch need Accessibility permission"])
            }
            if retry == nil {
                retry = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.start() }
            }
            return
        }
        retry?.invalidate()
        retry = nil
        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        self.tap = tap
    }

    func observe(_ type: CGEventType, _ event: CGEvent) {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            return
        }
        guard event.getIntegerValueField(.eventSourceUserData) != syntheticMarker else { return }
        if type == .keyDown && event.getIntegerValueField(.keyboardEventKeycode) == Int64(kVK_Escape) {
            let now = Date()
            if let last = lastEscape, now.timeIntervalSince(last) < 1.0, session || !accessibility.focusedIsTextInput() {
                lastEscape = nil
                Wire.shared.event("kill_switch")
                return
            }
            lastEscape = now
            return
        }
        guard agentActive else { return }
        let location = event.location
        switch type {
        case .mouseMoved, .leftMouseDragged:
            guard let start = anchor else {
                anchor = location
                return
            }
            if hypot(location.x - start.x, location.y - start.y) > 24 {
                agentActive = false
                Wire.shared.event("user_input", ["at": wirePoint(location)])
            }
        default:
            agentActive = false
            Wire.shared.event("user_input", ["at": wirePoint(location)])
        }
    }

    func registerHotkey(_ keys: [String]) throws {
        let lowered = keys.map { $0.lowercased() }
        guard let main = lowered.last(where: { !["cmd", "ctrl", "alt", "shift"].contains($0) }),
              let code = keyCodes[main]
        else { throw HelperFailure.message("unknown hotkey \(keys.joined(separator: "+"))") }
        var modifiers: UInt32 = 0
        if lowered.contains("cmd") { modifiers |= UInt32(cmdKey) }
        if lowered.contains("ctrl") { modifiers |= UInt32(controlKey) }
        if lowered.contains("alt") { modifiers |= UInt32(optionKey) }
        if lowered.contains("shift") { modifiers |= UInt32(shiftKey) }
        if !handlerInstalled {
            var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            InstallEventHandler(GetApplicationEventTarget(), hotkeyCallback, 1, &spec, nil, nil)
            handlerInstalled = true
        }
        if let hotkey { UnregisterEventHotKey(hotkey) }
        var reference: EventHotKeyRef?
        let identifier = EventHotKeyID(signature: OSType(0x4D4E4743), id: 1)
        let status = RegisterEventHotKey(UInt32(code), modifiers, identifier, GetApplicationEventTarget(), 0, &reference)
        guard status == noErr else { throw HelperFailure.message("the hotkey is taken by another app (\(status))") }
        hotkey = reference
    }
}
