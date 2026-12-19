import AVFoundation
import FluidAudio
import Foundation
import WhisperKit

private let sampleRate = 16_000.0
private let whisperEngine = "whisper_large_v3_turbo"
private let whisperVariant = "large-v3-v20240930_turbo_632MB"
private let firstPartial = Int(sampleRate * 1.5)
private let partialInterval = Int(sampleRate)
private let prerollLength = Int(sampleRate * 0.3)
private let longestUtterance = Int(sampleRate * 25)
private let confidence: Float = -0.3

final class Voice: @unchecked Sendable {
    private var engine = AVAudioEngine()
    private let synthesizer = AVSpeechSynthesizer()
    private var running = false
    private var locale: Locale = .current
    private var language: String?
    private var thresholdDb: Float = -45
    private var endpointing = Endpointing(silenceMs: 650)
    private var speaking = false
    private var announced = false
    private var lastLevel = Date.distantPast
    private var samples: [Float] = []
    private var preroll: [Float] = []
    private var spoken = 0
    private var transcribed = 0
    private var hearing: Hearing?
    private var words = ""
    private var converter: AVAudioConverter?
    private var inflight: Task<Void, Never>?
    private var generation = 0
    private var lastSynthesis = Date.distantPast
    private var whisper: WhisperKit?
    private var noise = NoiseFloor()
    private var voicedSamples = 0
    private var confirmed: Set<Int> = []
    private var vad: VadManager?
    private var vadState = VadStreamState.initial()
    private var vadPending: [Float] = []
    private var vadTask: Task<Void, Never>?
    private var downloadProgress: Double?
    private var downloadTask: Task<Void, Never>?
    private var lastProgress = Date.distantPast
    private var microphone = ""

    private var markerDirectory: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Mango/live-voice", isDirectory: true)
    }

    private var marker: URL {
        markerDirectory.appendingPathComponent("\(whisperVariant).ready")
    }

    private var ready: Bool {
        FileManager.default.fileExists(atPath: marker.path)
    }

    private var recordedFolder: String? {
        (try? String(contentsOf: marker, encoding: .utf8)).flatMap { $0.isEmpty ? nil : $0 }
    }

    private func markReady(folder: URL) {
        try? FileManager.default.createDirectory(at: markerDirectory, withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: marker.path, contents: Data(folder.path.utf8))
    }

    private func removeFiles() {
        let recorded = recordedFolder.map { URL(fileURLWithPath: $0) }
        try? FileManager.default.removeItem(at: marker)
        if let recorded { try? FileManager.default.removeItem(at: recorded) }
    }

    func models() async -> [JSON] {
        if let downloadProgress {
            return [["engine": whisperEngine, "state": "downloading", "progress": downloadProgress]]
        }
        return [["engine": whisperEngine, "state": ready ? "ready" : "not_downloaded"]]
    }

    private func status(_ state: String, _ progress: Double? = nil, reason: String? = nil) {
        var fields: JSON = ["engine": whisperEngine, "state": state]
        if let progress { fields["progress"] = progress }
        if let reason { fields["reason"] = reason }
        Wire.shared.event("voice_model", fields)
    }

    private func progress(_ value: Double) {
        guard let current = downloadProgress else { return }
        let next = min(0.99, max(current, value))
        downloadProgress = next
        let now = Date()
        guard now.timeIntervalSince(lastProgress) > 0.25 || next - current > 0.05 else { return }
        lastProgress = now
        status("downloading", next)
    }

    func download() {
        guard downloadProgress == nil else { return }
        downloadProgress = 0
        status("downloading", 0)
        downloadTask = Task { @MainActor in
            do {
                let folder = try await downloadWhisper()
                try Task.checkCancellation()
                downloadProgress = nil
                downloadTask = nil
                markReady(folder: folder)
                status("ready")
            } catch {
                downloadProgress = nil
                downloadTask = nil
                if Task.isCancelled || error is CancellationError || (error as? URLError)?.code == .cancelled {
                    whisper = nil
                    removeFiles()
                    status("not_downloaded")
                } else {
                    status("unavailable", reason: error.localizedDescription)
                }
            }
        }
    }

    func cancelDownload() {
        downloadTask?.cancel()
    }

    func delete() async {
        downloadTask?.cancel()
        stop()
        whisper = nil
        removeFiles()
        status("not_downloaded")
    }

    private func downloadWhisper() async throws -> URL {
        let folder = try await WhisperKit.download(
            variant: whisperVariant,
            downloadBase: markerDirectory.appendingPathComponent("huggingface", isDirectory: true)
        ) { update in
            DispatchQueue.main.async { self.progress(update.fractionCompleted * 0.95) }
        }
        try Task.checkCancellation()
        whisper = try await WhisperKit(WhisperKitConfig(model: whisperVariant, modelFolder: folder.path, download: false))
        return folder
    }

    private func loadWhisper() async throws {
        if whisper != nil { return }
        guard let folder = recordedFolder else { throw HelperFailure.message("Download the Whisper model in Settings first") }
        whisper = try await WhisperKit(WhisperKitConfig(model: whisperVariant, modelFolder: folder, download: false))
    }

    func start(locale identifier: String?, thresholdDb: Float, silenceMs: Int, microphone: String) async throws {
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
            throw HelperFailure.permission("microphone")
        }
        try await prepare(locale: identifier, thresholdDb: thresholdDb, silenceMs: silenceMs)
        if running && microphone == self.microphone { return }
        stop()
        self.engine = AVAudioEngine()
        let input = self.engine.inputNode
        if !microphone.isEmpty, var device = Microphones.device(uid: microphone) {
            guard let unit = input.audioUnit else {
                throw HelperFailure.message("Could not open the microphone")
            }
            let status = AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &device, UInt32(MemoryLayout<AudioDeviceID>.size))
            guard status == noErr else { throw HelperFailure.message("Could not switch to the selected microphone (\(status))") }
        }
        self.microphone = microphone
        converter = nil
        input.installTap(onBus: 0, bufferSize: 1024, format: input.inputFormat(forBus: 0)) { [weak self] buffer, _ in
            self?.receive(buffer)
        }
        self.engine.prepare()
        try self.engine.start()
        running = true
        VoiceLog.note("listening language=\(language ?? "auto") threshold=\(VoiceLog.level(thresholdDb)) dB silence=\(silenceMs) ms vad=\(vad == nil ? "off" : "on")")
    }

    func prepare(locale identifier: String?, thresholdDb: Float, silenceMs: Int) async throws {
        locale = identifier.map(Locale.init(identifier:)) ?? .current
        language = identifier.flatMap { Locale(identifier: $0).language.languageCode?.identifier }
        self.thresholdDb = thresholdDb
        endpointing = Endpointing(silenceMs: silenceMs)
        guard ready else { throw HelperFailure.message("Download the Whisper model in Settings first") }
        try await loadWhisper()
        await loadVad()
    }

    func stop() {
        guard running else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        running = false
        speaking = false
    }

    func speak(_ text: String) {
        guard !text.isEmpty else { return }
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice(language: locale.identifier)
        utterance.rate = AVSpeechUtteranceDefaultSpeechRate * 1.1
        synthesizer.speak(utterance)
    }

    func receive(_ buffer: AVAudioPCMBuffer) {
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
            self?.process(mono: mono, db: db, at: now)
        }
    }

    private func resample(_ buffer: AVAudioPCMBuffer) -> [Float] {
        if converter?.inputFormat != buffer.format {
            converter = AVAudioConverter(from: buffer.format, to: AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false)!)
        }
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

    private func process(mono: [Float], db: Float, at now: Date) {
        if synthesizer.isSpeaking { lastSynthesis = now }
        if now.timeIntervalSince(lastSynthesis) < 0.3 { return }
        let voiced = db > noise.threshold(minimum: thresholdDb)
        if !voiced && !speaking { noise.observe(db) }
        score(mono)
        if voiced && !speaking { begin(level: db) }
        guard speaking else {
            remember(mono)
            return
        }
        samples.append(contentsOf: mono)
        if voiced {
            voicedSamples += mono.count
            spoken = samples.count
        }
        advance()
    }

    private func remember(_ mono: [Float]) {
        preroll.append(contentsOf: mono)
        if preroll.count > prerollLength { preroll.removeFirst(preroll.count - prerollLength) }
    }

    private func begin(level db: Float) {
        speaking = true
        announced = false
        generation += 1
        voicedSamples = 0
        confirmed = confirmed.filter { $0 >= generation - 1 }
        samples = preroll
        preroll.removeAll()
        spoken = samples.count
        transcribed = 0
        hearing = nil
        words = ""
        VoiceLog.note("utterance \(generation) began at \(VoiceLog.level(db)) dB (threshold \(VoiceLog.level(noise.threshold(minimum: thresholdDb))) dB)")
    }

    private func advance() {
        guard speaking else { return }
        let silence = (samples.count - spoken) * 1000 / Int(sampleRate)
        if samples.count >= longestUtterance {
            finish(words)
            return
        }
        guard isSpeech(generation) else {
            if silence >= endpointing.silenceMs { finish("") }
            return
        }
        if !announced {
            announced = true
            Wire.shared.event("speech", ["kind": "began"])
        }
        switch endpointing.decide(silenceMs: silence, spoken: spoken, hearing: hearing, busy: inflight != nil) {
        case .finish(let text):
            finish(text)
        case .transcribe:
            transcribe()
        case .listen:
            if silence == 0, samples.count >= firstPartial, samples.count - transcribed >= partialInterval { transcribe() }
        }
    }

    private func isSpeech(_ utterance: Int) -> Bool {
        let voiced = Double(voicedSamples) / sampleRate
        return voiced >= 0.25 && (confirmed.contains(utterance) || (vad == nil && voiced >= 0.4))
    }

    private func score(_ mono: [Float]) {
        guard let vad else { return }
        vadPending.append(contentsOf: mono)
        while vadPending.count >= VadManager.chunkSize {
            let chunk = Array(vadPending.prefix(VadManager.chunkSize))
            vadPending.removeFirst(VadManager.chunkSize)
            let previous = vadTask
            vadTask = Task { @MainActor [weak self] in
                await previous?.value
                guard let self, let result = try? await vad.processStreamingChunk(chunk, state: self.vadState) else { return }
                self.vadState = result.state
                if result.probability >= 0.6, self.speaking { self.confirmed.insert(self.generation) }
            }
        }
    }

    private func loadVad() async {
        guard vad == nil else { return }
        vad = try? await VadManager(config: VadConfig(defaultThreshold: 0.6))
        vadState = VadStreamState.initial()
        vadPending.removeAll()
    }

    private func finish(_ text: String) {
        guard speaking else { return }
        speaking = false
        let accepted = isSpeech(generation)
        let request = text.isEmpty ? words : text
        let silence = (samples.count - spoken) * 1000 / Int(sampleRate)
        VoiceLog.note("utterance \(generation) ended after \(silence) ms of silence: heard \(VoiceLog.seconds(voicedSamples)) s of \(VoiceLog.seconds(samples.count)) s, vad confirmed=\(confirmed.contains(generation) ? "yes" : "no"), accepted=\(accepted ? "yes" : "no"), \(request.count) chars")
        guard accepted, !request.isEmpty else { return }
        Wire.shared.event("speech", ["kind": "final", "text": request])
    }

    private func hear(_ result: Hearing) {
        hearing = result
        let fresh = !result.text.isEmpty && result.text != words
        if fresh { words = result.text }
        advance()
        if speaking, fresh { Wire.shared.event("speech", ["kind": "partial", "text": result.text]) }
    }

    private func transcribe() {
        guard inflight == nil else { return }
        let audio = samples
        let utterance = generation
        transcribed = audio.count
        inflight = Task { @MainActor [weak self] in
            guard let self else { return }
            let began = Date()
            let result = await self.recognize(audio)
            self.inflight = nil
            VoiceLog.note("\(result.sure ? "sure" : "doubtful") transcript for utterance \(utterance): \(result.text.count) chars from \(VoiceLog.seconds(audio.count)) s in \(Int(Date().timeIntervalSince(began) * 1000)) ms")
            guard utterance == self.generation, self.speaking else { return }
            self.hear(result)
        }
    }

    private func recognize(_ audio: [Float]) async -> Hearing {
        guard let whisper else { return Hearing(covered: audio.count, text: "", sure: false) }
        let options = DecodingOptions(
            language: language, temperatureFallbackCount: 2, detectLanguage: language == nil,
            withoutTimestamps: true, windowClipTime: 0, suppressBlank: true
        )
        do {
            let results = try await whisper.transcribe(audioArray: audio, decodeOptions: options)
            let sure = results.flatMap(\.segments).allSatisfy { $0.temperature == 0 && $0.avgLogprob >= confidence }
            let text = SpeechFilter.clean(results.map(\.text).joined(separator: " "))
            return Hearing(covered: audio.count, text: text, sure: sure)
        } catch {
            Wire.shared.event("error", ["message": "Transcription failed: \(error.localizedDescription)"])
            return Hearing(covered: audio.count, text: "", sure: false)
        }
    }
}