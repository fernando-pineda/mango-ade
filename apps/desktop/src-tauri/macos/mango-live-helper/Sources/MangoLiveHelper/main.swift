import AppKit
import Foundation

let protocolVersion = 1

let application = NSApplication.shared
application.setActivationPolicy(.accessory)

let capture = Capture()
let accessibility = Accessibility()
let input = Input(accessibility: accessibility)
let overlay = Overlay()
let monitor = Monitor(accessibility: accessibility)
let voice = Voice()

@MainActor
func handle(_ request: JSON) async throws -> Any? {
    let op = request.string("op") ?? ""
    switch op {
    case "hello":
        return [
            "version": protocolVersion,
            "os": ProcessInfo.processInfo.operatingSystemVersionString,
            "language": Locale.preferredLanguages.first ?? Locale.current.identifier,
            "defaultBrowser": URL(string: "https://example.com").flatMap { NSWorkspace.shared.urlForApplication(toOpen: $0) }.map { FileManager.default.displayName(atPath: $0.path).replacingOccurrences(of: ".app", with: "") } ?? NSNull(),
        ] as JSON
    case "capture_start":
        try await capture.start(
            fps: request.int("fps") ?? 15,
            maxWidth: request.int("max_width") ?? 1280,
            maxHeight: request.int("max_height") ?? 720,
            quality: request.double("quality") ?? 0.75
        )
        return nil
    case "capture_stop":
        await capture.stop()
        return nil
    case "frame":
        try await capture.ensureRunning()
        return try capture.jpegFrame()
    case "tiles":
        try await capture.ensureRunning()
        return ["tiles": try capture.currentTiles().base64EncodedString(), "changed": false] as JSON
    case "settle":
        guard let encoded = request.string("baseline"), let baseline = Data(base64Encoded: encoded) else {
            throw HelperFailure.message("settle needs a baseline")
        }
        try await capture.ensureRunning()
        accessibility.armChangeWatch()
        let outcome = await capture.settle(
            baseline: [UInt8](baseline),
            quietMs: request.int("quiet_ms") ?? 120,
            noChangeMs: request.int("no_change_ms") ?? 350,
            timeoutMs: request.int("timeout_ms") ?? 1500,
            axChanged: { accessibility.consumeChange() }
        )
        if outcome.changed { accessibility.markDirty() }
        return ["tiles": Data(outcome.tiles).base64EncodedString(), "changed": outcome.changed] as JSON
    case "display":
        return capture.displayGeometry()
    case "accessibility":
        return try accessibility.snapshot(
            maxElements: request.int("max_elements") ?? 150,
            since: request.string("since"),
            ocr: { capture.recognizeText(display: capture.displayRect()) }
        )
    case "execute":
        guard let action = request.object("action") else { throw HelperFailure.message("execute needs an action") }
        defer { accessibility.markDirty() }
        try await input.execute(action)
        return nil
    case "overlay":
        guard let command = request.object("command") else { throw HelperFailure.message("overlay needs a command") }
        overlay.apply(command)
        return nil
    case "agent_active":
        monitor.setAgent(request.bool("active") ?? false)
        return nil
    case "permissions":
        return Permissions.status()
    case "request_permission":
        await Permissions.request(request.string("kind") ?? "")
        return nil
    case "open_settings":
        Permissions.openSettings(request.string("kind") ?? "")
        return nil
    case "register_hotkey":
        try monitor.registerHotkey(request.strings("keys"))
        return nil
    case "listen":
        if request.bool("on") ?? false {
            try await voice.start(
                locale: request.string("locale"),
                thresholdDb: Float(request.double("vad_threshold_db") ?? -45),
                silenceMs: request.int("silence_ms") ?? 650,
                microphone: request.string("microphone") ?? ""
            )
        } else {
            await voice.stop()
        }
        return nil
    case "microphones":
        return Microphones.list()
    case "voice_models":
        return await voice.models()
    case "download_voice_model":
        voice.download()
        return nil
    case "cancel_voice_model_download":
        voice.cancelDownload()
        return nil
    case "delete_voice_model":
        await voice.delete()
        return nil
    case "speak":
        voice.speak(request.string("text") ?? "")
        return nil
    case "shutdown":
        overlay.apply(["op": "hide"])
        await capture.stop()
        await voice.stop()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { exit(0) }
        return nil
    default:
        throw HelperFailure.message("unknown op \(op)")
    }
}

Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
        guard let data = line.data(using: .utf8),
              let request = (try? JSONSerialization.jsonObject(with: data)) as? JSON,
              let id = request.int("id")
        else { continue }
        Task { @MainActor in
            do {
                Wire.shared.reply(id, try await handle(request))
            } catch {
                Wire.shared.fail(id, error)
            }
        }
    }
    DispatchQueue.main.async {
        overlay.apply(["op": "hide"])
        exit(0)
    }
}

let signals = [SIGINT, SIGTERM, SIGHUP, SIGQUIT].map { number in
    signal(number, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
    source.setEventHandler {
        overlay.apply(["op": "hide"])
        exit(0)
    }
    source.resume()
    return source
}

monitor.start()
application.run()
