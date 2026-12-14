import Accelerate
import AppKit
import CoreImage
import CoreMedia
import Foundation
import ScreenCaptureKit
import Vision

let tileSide = 16
let tileDelta: UInt8 = 6

func tilesDiffer(_ a: [UInt8], _ b: [UInt8]) -> Bool {
    guard a.count == b.count else { return true }
    for index in 0..<a.count where (a[index] > b[index] ? a[index] - b[index] : b[index] - a[index]) > tileDelta {
        return true
    }
    return false
}

final class Capture: NSObject, SCStreamOutput, SCStreamDelegate {
    private let queue = DispatchQueue(label: "app.mango.live.capture", qos: .userInteractive)
    private let lock = NSLock()
    private let context = CIContext(options: [.useSoftwareRenderer: false])
    private var stream: SCStream?
    private var latest: CVPixelBuffer?
    private var tiles = [UInt8](repeating: 0, count: tileSide * tileSide)
    private var seq: UInt64 = 0
    private var quality = 0.75
    private var display: SCDisplay?
    private var waiters: [(UInt64) -> Void] = []
    private var settings = (fps: 15, maxWidth: 1280, maxHeight: 720)

    func ensureRunning() async throws {
        if stream == nil {
            try await start(fps: settings.fps, maxWidth: settings.maxWidth, maxHeight: settings.maxHeight, quality: quality)
        }
        if snapshot().0 == nil { await waitFrame(timeoutMs: 500) }
    }

    func start(fps: Int, maxWidth: Int, maxHeight: Int, quality: Double) async throws {
        guard CGPreflightScreenCaptureAccess() else { throw HelperFailure.permission("screen_recording") }
        if stream != nil { return }
        self.quality = quality
        settings = (fps, maxWidth, maxHeight)
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let mouse = NSEvent.mouseLocation
        let screen = NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main
        let number = screen?.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber
        guard let display = content.displays.first(where: { $0.displayID == number?.uint32Value }) ?? content.displays.first else {
            throw HelperFailure.message("no display to capture")
        }
        let mine = ProcessInfo.processInfo.processIdentifier
        let parent = getppid()
        let excluded = content.applications.filter {
            $0.processID == mine || $0.processID == parent || $0.bundleIdentifier == "app.mango.desktop"
        }
        let filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
        let configuration = SCStreamConfiguration()
        let scale = min(1.0, min(Double(maxWidth) / Double(display.width), Double(maxHeight) / Double(display.height)))
        configuration.width = max(64, Int(Double(display.width) * scale))
        configuration.height = max(36, Int(Double(display.height) * scale))
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(1, fps)))
        configuration.pixelFormat = kCVPixelFormatType_32BGRA
        configuration.showsCursor = false
        configuration.queueDepth = 3
        let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        try await stream.startCapture()
        self.stream = stream
        self.display = display
    }

    func stop() async {
        guard let stream else { return }
        try? await stream.stopCapture()
        self.stream = nil
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        lock.lock()
        latest = nil
        lock.unlock()
        DispatchQueue.main.async { [weak self] in
            if self?.stream === stream { self?.stream = nil }
        }
        Wire.shared.event("error", ["message": "Screen capture stopped: \(error.localizedDescription)"])
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let raw = attachments.first?[.status] as? Int,
              SCFrameStatus(rawValue: raw) == .complete,
              let buffer = CMSampleBufferGetImageBuffer(sampleBuffer)
        else { return }
        let next = Capture.tiles(of: buffer)
        lock.lock()
        latest = buffer
        tiles = next
        seq += 1
        let current = seq
        let wake = waiters
        waiters.removeAll()
        lock.unlock()
        wake.forEach { $0(current) }
    }

    static func tiles(of buffer: CVPixelBuffer) -> [UInt8] {
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        var out = [UInt8](repeating: 0, count: tileSide * tileSide)
        guard let base = CVPixelBufferGetBaseAddress(buffer) else { return out }
        var source = vImage_Buffer(
            data: base,
            height: vImagePixelCount(CVPixelBufferGetHeight(buffer)),
            width: vImagePixelCount(CVPixelBufferGetWidth(buffer)),
            rowBytes: CVPixelBufferGetBytesPerRow(buffer)
        )
        var small = [UInt8](repeating: 0, count: tileSide * tileSide * 4)
        small.withUnsafeMutableBytes { bytes in
            var destination = vImage_Buffer(
                data: bytes.baseAddress,
                height: vImagePixelCount(tileSide),
                width: vImagePixelCount(tileSide),
                rowBytes: tileSide * 4
            )
            _ = vImageScale_ARGB8888(&source, &destination, nil, vImage_Flags(kvImageNoFlags))
        }
        for index in 0..<(tileSide * tileSide) {
            let b = UInt32(small[index * 4]), g = UInt32(small[index * 4 + 1]), r = UInt32(small[index * 4 + 2])
            out[index] = UInt8(min(255, (r * 299 + g * 587 + b * 114) / 1000))
        }
        return out
    }

    func currentTiles() throws -> Data {
        lock.lock()
        defer { lock.unlock() }
        guard latest != nil else { throw HelperFailure.message("no frame captured yet") }
        return Data(tiles)
    }

    private func snapshot() -> (CVPixelBuffer?, [UInt8], UInt64) {
        lock.lock()
        defer { lock.unlock() }
        return (latest, tiles, seq)
    }

    func jpegFrame() throws -> JSON {
        let (buffer, tiles, seq) = snapshot()
        guard let buffer else { throw HelperFailure.message("no frame captured yet") }
        let image = CIImage(cvPixelBuffer: buffer)
        let option = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let jpeg = context.jpegRepresentation(of: image, colorSpace: space, options: [option: quality])
        else { throw HelperFailure.message("JPEG encoding failed") }
        return [
            "seq": seq,
            "width": CVPixelBufferGetWidth(buffer),
            "height": CVPixelBufferGetHeight(buffer),
            "jpeg": jpeg.base64EncodedString(),
            "tiles": Data(tiles).base64EncodedString(),
        ]
    }

    func cgImage() -> CGImage? {
        guard let buffer = snapshot().0 else { return nil }
        let image = CIImage(cvPixelBuffer: buffer)
        return context.createCGImage(image, from: image.extent)
    }

    func settle(baseline: [UInt8], quietMs: Int, noChangeMs: Int, timeoutMs: Int, axChanged: @escaping @MainActor () -> Bool) async -> (tiles: [UInt8], changed: Bool) {
        let started = Date()
        var last = baseline
        var stableSince = started
        var changed = false
        while true {
            await waitFrame(timeoutMs: 25)
            let current = snapshot().1
            let now = Date()
            if tilesDiffer(current, last) {
                last = current
                stableSince = now
            }
            let accessibilityChanged = await axChanged()
            if tilesDiffer(current, baseline) || accessibilityChanged {
                changed = true
            }
            let elapsed = now.timeIntervalSince(started) * 1000
            let quiet = now.timeIntervalSince(stableSince) * 1000
            if changed && quiet >= Double(quietMs) { return (current, true) }
            if !changed && elapsed >= Double(noChangeMs) { return (current, false) }
            if elapsed >= Double(timeoutMs) { return (current, changed) }
        }
    }

    private func waitFrame(timeoutMs: Int) async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let once = Once(continuation)
            lock.lock()
            waiters.append { _ in once.resume() }
            lock.unlock()
            DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(timeoutMs)) { once.resume() }
        }
    }

    func displayRect() -> CGRect {
        guard let display else { return CGDisplayBounds(CGMainDisplayID()) }
        return CGDisplayBounds(display.displayID)
    }

    func displayGeometry() -> JSON {
        let id = display?.displayID ?? CGMainDisplayID()
        let bounds = CGDisplayBounds(id)
        let screen = NSScreen.screens.first {
            ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == id
        }
        return [
            "id": Int(id),
            "originX": Double(bounds.origin.x),
            "originY": Double(bounds.origin.y),
            "width": Double(bounds.width),
            "height": Double(bounds.height),
            "scale": Double(screen?.backingScaleFactor ?? 1),
        ]
    }

    func recognizeText(display: CGRect) -> [(String, CGRect)] {
        guard let image = cgImage() else { return [] }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .fast
        request.usesLanguageCorrection = false
        let handler = VNImageRequestHandler(cgImage: image, options: [:])
        guard (try? handler.perform([request])) != nil, let observations = request.results else { return [] }
        return observations.compactMap { observation in
            guard let text = observation.topCandidates(1).first?.string, !text.isEmpty else { return nil }
            let box = observation.boundingBox
            let rect = CGRect(
                x: display.origin.x + box.origin.x * display.width,
                y: display.origin.y + (1 - box.origin.y - box.height) * display.height,
                width: box.width * display.width,
                height: box.height * display.height
            )
            return (text, rect)
        }
    }
}

final class Once: @unchecked Sendable {
    private var continuation: CheckedContinuation<Void, Never>?
    private let lock = NSLock()

    init(_ continuation: CheckedContinuation<Void, Never>) {
        self.continuation = continuation
    }

    func resume() {
        lock.lock()
        let pending = continuation
        continuation = nil
        lock.unlock()
        pending?.resume()
    }
}
