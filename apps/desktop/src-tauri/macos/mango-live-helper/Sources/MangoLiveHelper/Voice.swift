import AVFoundation
import FluidAudio
import Foundation
import Speech
import WhisperKit

private let sampleRate = 16_000.0

final class Voice {
    private let engine = AVAudioEngine()
    private let synthesizer = AVSpeechSynthesizer()
    private var running = false
    private var selected = "apple_on_device"
    private var locale: Locale = .current
    private var thresholdDb: Float = -45
    private var silenceMs = 650
    private var speaking = false
    private var lastVoice = Date.distantPast
    private var lastLevel = Date.distantPast
    private var lastPartial = Date.distantPast
    private var samples: [Float] = []
    private var converter: AVAudioConverter?
    private var inflight: Task<Void, Never>?
    private var generation = 0
    private var finalSent = false
    private var partials: [Int: String] = [:]
    private var lastSynthesis = Date.distantPast
    private var apple: AppleUtterance?
    private var parakeet: AsrManager?
    private var whisper: WhisperKit?
    private var downloading: [String: Double] = [:]
    private let lock = NSLock()

    private var markerDirectory: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Mango/live-voice", isDirectory: true)
    }

    private func ready(_ engine: String) -> Bool {
        FileManager.default.fileExists(atPath: markerDirectory.appendingPathComponent("\(engine).ready").path)
    }

    private func markReady(_ engine: String) {
        try? FileManager.default.createDirectory(at: markerDirectory, withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: markerDirectory.appendingPathComponent("\(engine).ready").path, contents: Data())
    }

    func models() async -> [JSON] {
        var apple: JSON = ["engine": "apple_on_device", "state": "built_in"]
        #if compiler(>=6.2)
        if #available(macOS 26.0, *) {
            if let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) {
                let transcriber = SpeechTranscriber(locale: supported, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
                if await AssetInventory.status(forModules: [transcriber]) != .installed {
                    apple["state"] = "not_downloaded"
                }
            }
        }
        #endif
        if apple["state"] as? String == "built_in", SFSpeechRecognizer(locale: locale)?.supportsOnDeviceRecognition == false {
            apple = ["engine": "apple_on_device", "state": "unavailable", "reason": "On-device recognition is not available for \(locale.identifier)"]
        }
        return [apple] + ["parakeet_tdt_v3", "whisper_large_v3_turbo"].map { engine in
            if let progress = downloading[engine] {
                return ["engine": engine, "state": "downloading", "progress": progress]
            }
            return ["engine": engine, "state": ready(engine) ? "ready" : "not_downloaded"]
        }
    }

    private func status(_ engine: String, _ state: String, _ progress: Double? = nil, reason: String? = nil) {
        var fields: JSON = ["engine": engine, "state": state]
        if let progress { fields["progress"] = progress }
        if let reason { fields["reason"] = reason }
        Wire.shared.event("voice_model", fields)
    }

    func download(_ engine: String) {
        guard downloading[engine] == nil else { return }
        downloading[engine] = 0
        status(engine, "downloading", 0)
        Task { @MainActor in
            do {
                switch engine {
                case "parakeet_tdt_v3": try await loadParakeet()
                case "whisper_large_v3_turbo": try await loadWhisper()
                default: try await installApple()
                }
                downloading[engine] = nil
                markReady(engine)
                status(engine, engine == "apple_on_device" ? "built_in" : "ready")
            } catch {
                downloading[engine] = nil
                status(engine, "unavailable", reason: error.localizedDescription)
            }
        }
    }

    private func installApple() async throws {
        #if compiler(>=6.2)
        if #available(macOS 26.0, *),
           let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) {
            let transcriber = SpeechTranscriber(locale: supported, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
            if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
                try await request.downloadAndInstall()
            }
        }
        #endif
    }

    private func loadParakeet() async throws {
        if parakeet != nil { return }
        let models = try await AsrModels.downloadAndLoad(version: .v3)
        let manager = AsrManager(config: .default)
        try await manager.loadModels(models)
        parakeet = manager
    }

    private func loadWhisper() async throws {
        if whisper != nil { return }
        whisper = try await WhisperKit(WhisperKitConfig(model: "large-v3-v20240930_turbo"))
    }

    func start(engine: String, locale identifier: String?, thresholdDb: Float, silenceMs: Int) async throws {
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
            throw HelperFailure.permission("microphone")
        }
        selected = engine
        locale = identifier.map(Locale.init(identifier:)) ?? .current
        self.thresholdDb = thresholdDb
        self.silenceMs = silenceMs
        switch engine {
        case "parakeet_tdt_v3":
            guard ready(engine) else { throw HelperFailure.message("Download Parakeet TDT v3 in Settings first") }
            try await loadParakeet()
        case "whisper_large_v3_turbo":
            guard ready(engine) else { throw HelperFailure.message("Download Whisper Large v3 Turbo in Settings first") }
            try await loadWhisper()
        default:
            guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
                throw HelperFailure.permission("speech_recognition")
            }
        }
        if running { return }
        let input = self.engine.inputNode
        let format = input.outputFormat(forBus: 0)
        converter = AVAudioConverter(from: format, to: AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false)!)
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            self?.receive(buffer)
        }
        self.engine.prepare()
        try self.engine.start()
        running = true
    }

    func stop() async {
        guard running else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        running = false
        await finishUtterance()
    }

    func speak(_ text: String) {
        guard !text.isEmpty else { return }
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice(language: locale.identifier)
        utterance.rate = AVSpeechUtteranceDefaultSpeechRate * 1.1
        synthesizer.speak(utterance)
    }

    private func receive(_ buffer: AVAudioPCMBuffer) {
        guard let channel = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return }
        var sum: Float = 0
        for index in 0..<Int(buffer.frameLength) { sum += channel[index] * channel[index] }
        let rms = sqrt(sum / Float(buffer.frameLength))
        let db = 20 * log10(max(rms, 1e-7))
        let now = Date()
        if now.timeIntervalSince(lastLevel) > 0.066 {
            lastLevel = now
            Wire.shared.event("level", ["rms": Double(min(1, max(0, (db + 60) / 60)))])
        }
        let mono = resample(buffer)
        DispatchQueue.main.async { [weak self] in
            self?.process(buffer: buffer, mono: mono, voiced: db > (self?.thresholdDb ?? -45), at: now)
        }
    }

    private func resample(_ buffer: AVAudioPCMBuffer) -> [Float] {
        guard let converter else { return [] }
        let ratio = sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio + 32)
        guard let output = AVAudioPCMBuffer(pcmFormat: converter.outputFormat, frameCapacity: capacity) else { return [] }
        var fed = false
        var error: NSError?
        converter.convert(to: output, error: &error) { _, status in
            if fed {
                status.pointee = .noDataNow
                return nil
            }
            fed = true
            status.pointee = .haveData
            return buffer
        }
        guard error == nil, let data = output.floatChannelData?[0] else { return [] }
        return Array(UnsafeBufferPointer(start: data, count: Int(output.frameLength)))
    }

    private func process(buffer: AVAudioPCMBuffer, mono: [Float], voiced: Bool, at now: Date) {
        if synthesizer.isSpeaking { lastSynthesis = now }
        if now.timeIntervalSince(lastSynthesis) < 0.3 { return }
        if voiced {
            lastVoice = now
            if !speaking {
                speaking = true
                generation += 1
                finalSent = false
                partials = partials.filter { $0.key >= generation - 1 }
                samples.removeAll()
                if selected == "apple_on_device" {
                    apple = AppleUtterance(locale: locale)
                }
            }
        }
        guard speaking else { return }
        samples.append(contentsOf: mono)
        apple?.append(buffer)
        if selected != "apple_on_device", now.timeIntervalSince(lastPartial) > (selected == "parakeet_tdt_v3" ? 0.24 : 0.7) {
            lastPartial = now
            transcribe(final: false)
        }
        if now.timeIntervalSince(lastVoice) * 1000 > Double(silenceMs) {
            Task { @MainActor in await finishUtterance() }
        }
    }

    private func finishUtterance() async {
        guard speaking else { return }
        speaking = false
        if let utterance = apple {
            apple = nil
            utterance.finish()
            return
        }
        transcribe(final: true)
    }

    private func transcribe(final: Bool) {
        if inflight != nil && !final { return }
        let audio = samples
        let engine = selected
        let language = locale.language.languageCode?.identifier
        let utterance = generation
        let previous = inflight
        let task = Task { @MainActor [weak self] in
            await previous?.value
            guard let self else { return }
            var text = ""
            var failed = false
            if audio.count > Int(sampleRate * 0.3) {
                do {
                    if engine == "parakeet_tdt_v3", let parakeet {
                        var decoderState = TdtDecoderState.make(decoderLayers: await parakeet.decoderLayerCount)
                        text = try await parakeet.transcribe(audio, decoderState: &decoderState).text
                    } else if let whisper {
                        let options = DecodingOptions(language: language)
                        text = try await whisper.transcribe(audioArray: audio, decodeOptions: options).map(\.text).joined(separator: " ")
                    }
                } catch {
                    failed = true
                    Wire.shared.event("error", ["message": "Transcription failed: \(error.localizedDescription)"])
                }
            }
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if final {
                let result = failed || trimmed.isEmpty ? self.partials[utterance] ?? "" : trimmed
                self.partials[utterance] = nil
                if !result.isEmpty {
                    Wire.shared.event("speech", ["kind": "final", "text": result])
                }
            } else if utterance == self.generation, !self.finalSent, !failed, !trimmed.isEmpty {
                self.partials[utterance] = trimmed
                Wire.shared.event("speech", ["kind": "partial", "text": trimmed])
            }
        }
        inflight = task
        if final { finalSent = true }
        Task { @MainActor [weak self] in
            await task.value
            if self?.inflight == task { self?.inflight = nil }
        }
    }
}

final class AppleUtterance {
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var modern: AnyObject?
    private var sent = false

    init(locale: Locale) {
        #if compiler(>=6.2)
        if #available(macOS 26.0, *) {
            let session = AnalyzerSession(locale: locale) { [weak self] text, isFinal in self?.emit(text, isFinal) }
            modern = session
            return
        }
        #endif
        guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.supportsOnDeviceRecognition else {
            Wire.shared.event("error", ["message": "On-device speech is not available for \(locale.identifier)"])
            return
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.taskHint = .dictation
        self.request = request
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            if let result {
                self?.emit(result.bestTranscription.formattedString, result.isFinal)
            } else if error != nil {
                self?.emit(self?.lastText ?? "", true)
            }
        }
    }

    private var lastText = ""

    private func emit(_ text: String, _ isFinal: Bool) {
        guard !sent else { return }
        if isFinal {
            sent = true
            if text.isEmpty { return }
        } else {
            lastText = text
        }
        Wire.shared.event("speech", ["kind": isFinal ? "final" : "partial", "text": text])
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        request?.append(buffer)
        #if compiler(>=6.2)
        if #available(macOS 26.0, *) { (modern as? AnalyzerSession)?.append(buffer) }
        #endif
    }

    func finish() {
        request?.endAudio()
        #if compiler(>=6.2)
        if #available(macOS 26.0, *) { (modern as? AnalyzerSession)?.finish() }
        #endif
    }
}

#if compiler(>=6.2)
@available(macOS 26.0, *)
final class AnalyzerSession {
    private let continuation: AsyncStream<AnalyzerInput>.Continuation
    private var converter: AVAudioConverter?
    private var format: AVAudioFormat?
    private var analyzer: SpeechAnalyzer?
    private var pending: [AVAudioPCMBuffer] = []
    private var unusable = false

    init(locale: Locale, emit: @escaping (String, Bool) -> Void) {
        let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
        self.continuation = continuation
        Task { @MainActor in
            guard let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else {
                Wire.shared.event("error", ["message": "SpeechAnalyzer does not support \(locale.identifier)"])
                return
            }
            let transcriber = SpeechTranscriber(locale: supported, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
            let analyzer = SpeechAnalyzer(modules: [transcriber])
            self.analyzer = analyzer
            self.format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber])
            let queued = self.pending
            self.pending.removeAll()
            guard self.format != nil else {
                self.unusable = true
                Wire.shared.event("error", ["message": "SpeechAnalyzer has no audio format for \(locale.identifier)"])
                return
            }
            queued.forEach { self.append($0) }
            Task {
                var finalized = ""
                do {
                    for try await result in transcriber.results {
                        let text = String(result.text.characters)
                        if result.isFinal {
                            finalized += text
                            emit(finalized, false)
                        } else {
                            emit(finalized + text, false)
                        }
                    }
                } catch {
                    Wire.shared.event("error", ["message": "SpeechAnalyzer failed: \(error.localizedDescription)"])
                }
                emit(finalized, true)
            }
            do {
                try await analyzer.start(inputSequence: stream)
            } catch {
                Wire.shared.event("error", ["message": "SpeechAnalyzer could not start: \(error.localizedDescription)"])
            }
        }
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        if unusable { return }
        guard let format else {
            guard pending.count < 250 else { return }
            if let copy = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: buffer.frameLength) {
                copy.frameLength = buffer.frameLength
                let channels = Int(buffer.format.channelCount)
                if let source = buffer.floatChannelData, let target = copy.floatChannelData {
                    for channel in 0..<channels {
                        target[channel].update(from: source[channel], count: Int(buffer.frameLength))
                    }
                    pending.append(copy)
                }
            }
            return
        }
        if converter == nil { converter = AVAudioConverter(from: buffer.format, to: format) }
        guard let converter else { return }
        let ratio = format.sampleRate / buffer.format.sampleRate
        guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(buffer.frameLength) * ratio + 32)) else { return }
        var fed = false
        var error: NSError?
        converter.convert(to: output, error: &error) { _, status in
            if fed {
                status.pointee = .noDataNow
                return nil
            }
            fed = true
            status.pointee = .haveData
            return buffer
        }
        if error == nil { continuation.yield(AnalyzerInput(buffer: output)) }
    }

    func finish() {
        continuation.finish()
        Task { try? await analyzer?.finalizeAndFinishThroughEndOfInput() }
    }
}
#endif
