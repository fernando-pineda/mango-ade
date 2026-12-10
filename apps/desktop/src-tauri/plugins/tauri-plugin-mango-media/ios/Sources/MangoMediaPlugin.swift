import AVFoundation
import Foundation
import SwiftRs
import Tauri
import UIKit
import WebKit

private struct ProbeArgs: Decodable {
  let path: String
}

private struct EncodeArgs: Decodable {
  let inputPath: String
  let outputPath: String
  let width: Int
  let height: Int
  let fps: Double
  let videoBitrate: Int
  let audioBitrate: Int
}

private struct VideoInfo: Encodable {
  let durationSecs: Double
  let width: Int
  let height: Int
  let codec: String
  let fps: Double
  let hasAudio: Bool
  let sizeBytes: UInt64
}

private enum MediaError: LocalizedError {
  case noVideoTrack
  case unreadable(String)
  case unwritable(String)

  var errorDescription: String? {
    switch self {
    case .noVideoTrack:
      return "the file has no video track"
    case .unreadable(let detail):
      return "the video could not be read: \(detail)"
    case .unwritable(let detail):
      return "the compressed video could not be written: \(detail)"
    }
  }
}

private final class SamplePump: @unchecked Sendable {
  private let output: AVAssetReaderOutput
  private let input: AVAssetWriterInput
  private let queue: DispatchQueue
  private let lock = NSLock()
  private var continuation: CheckedContinuation<Bool, Never>?
  private var stopped = false

  init(output: AVAssetReaderOutput, input: AVAssetWriterInput, label: String) {
    self.output = output
    self.input = input
    self.queue = DispatchQueue(label: label)
  }

  func run() async -> Bool {
    await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
      lock.lock()
      guard !stopped else {
        lock.unlock()
        continuation.resume(returning: false)
        return
      }
      self.continuation = continuation
      lock.unlock()
      input.requestMediaDataWhenReady(on: queue) {
        while !self.isStopped && self.input.isReadyForMoreMediaData {
          guard let buffer = self.output.copyNextSampleBuffer() else {
            self.input.markAsFinished()
            self.stop(completed: true)
            return
          }
          if !self.input.append(buffer) {
            self.stop(completed: false)
            return
          }
        }
      }
    }
  }

  func stop(completed: Bool) {
    lock.lock()
    let pending = continuation
    continuation = nil
    stopped = true
    lock.unlock()
    pending?.resume(returning: completed)
  }

  private var isStopped: Bool {
    lock.lock()
    defer { lock.unlock() }
    return stopped
  }
}

final class MangoMediaPlugin: Plugin {
  @objc public func probeVideo(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ProbeArgs.self)
    Task {
      do {
        invoke.resolve(try await Self.probe(URL(fileURLWithPath: args.path)))
      } catch {
        invoke.reject(error.localizedDescription)
      }
    }
  }

  @objc public func encodeVideo(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(EncodeArgs.self)
    Task {
      let output = URL(fileURLWithPath: args.outputPath)
      let background = await Self.beginBackgroundTask()
      do {
        invoke.resolve(try await Self.encode(args, to: output))
      } catch {
        try? FileManager.default.removeItem(at: output)
        invoke.reject(error.localizedDescription)
      }
      await Self.endBackgroundTask(background)
    }
  }

  @MainActor
  private static func beginBackgroundTask() -> UIBackgroundTaskIdentifier {
    var task = UIBackgroundTaskIdentifier.invalid
    task = UIApplication.shared.beginBackgroundTask(withName: "app.mango.media.encode") {
      UIApplication.shared.endBackgroundTask(task)
      task = .invalid
    }
    return task
  }

  @MainActor
  private static func endBackgroundTask(_ task: UIBackgroundTaskIdentifier) {
    if task != .invalid {
      UIApplication.shared.endBackgroundTask(task)
    }
  }

  private static func asset(at url: URL) -> AVURLAsset {
    AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
  }

  private static func probe(_ url: URL) async throws -> VideoInfo {
    let asset = asset(at: url)
    guard let track = try await asset.loadTracks(withMediaType: .video).first else {
      throw MediaError.noVideoTrack
    }
    let (naturalSize, transform, frameRate, formats) = try await track.load(
      .naturalSize, .preferredTransform, .nominalFrameRate, .formatDescriptions)
    let duration = try await asset.load(.duration)
    let hasAudio = !(try await asset.loadTracks(withMediaType: .audio)).isEmpty
    let upright = uprightRect(naturalSize, transform)
    let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
    return VideoInfo(
      durationSecs: duration.seconds.isFinite ? duration.seconds : 0,
      width: Int(upright.width.rounded()),
      height: Int(upright.height.rounded()),
      codec: codecName(formats.first),
      fps: Double(frameRate),
      hasAudio: hasAudio,
      sizeBytes: (attributes[.size] as? NSNumber)?.uint64Value ?? 0)
  }

  private static func encode(_ args: EncodeArgs, to output: URL) async throws -> VideoInfo {
    try? FileManager.default.removeItem(at: output)
    let asset = asset(at: URL(fileURLWithPath: args.inputPath))
    guard let videoTrack = try await asset.loadTracks(withMediaType: .video).first else {
      throw MediaError.noVideoTrack
    }
    let audioTracks = args.audioBitrate > 0 ? try await asset.loadTracks(withMediaType: .audio) : []
    let (naturalSize, transform) = try await videoTrack.load(.naturalSize, .preferredTransform)
    let duration = try await asset.load(.duration)
    let renderSize = CGSize(width: args.width, height: args.height)
    let frameRate = max(1, Int32(args.fps.rounded()))

    let upright = uprightRect(naturalSize, transform)
    let layer = AVMutableVideoCompositionLayerInstruction(assetTrack: videoTrack)
    layer.setTransform(
      transform
        .concatenating(CGAffineTransform(translationX: -upright.minX, y: -upright.minY))
        .concatenating(
          CGAffineTransform(
            scaleX: renderSize.width / upright.width, y: renderSize.height / upright.height)),
      at: .zero)
    let instruction = AVMutableVideoCompositionInstruction()
    instruction.timeRange = CMTimeRange(start: .zero, duration: duration)
    instruction.layerInstructions = [layer]
    let composition = AVMutableVideoComposition()
    composition.renderSize = renderSize
    composition.frameDuration = CMTime(value: 1, timescale: frameRate)
    composition.instructions = [instruction]
    composition.colorPrimaries = AVVideoColorPrimaries_ITU_R_709_2
    composition.colorTransferFunction = AVVideoTransferFunction_ITU_R_709_2
    composition.colorYCbCrMatrix = AVVideoYCbCrMatrix_ITU_R_709_2

    let reader: AVAssetReader
    let writer: AVAssetWriter
    do {
      reader = try AVAssetReader(asset: asset)
    } catch {
      throw MediaError.unreadable(error.localizedDescription)
    }
    do {
      writer = try AVAssetWriter(outputURL: output, fileType: .mp4)
    } catch {
      throw MediaError.unwritable(error.localizedDescription)
    }
    writer.shouldOptimizeForNetworkUse = true

    let videoOutput = AVAssetReaderVideoCompositionOutput(
      videoTracks: [videoTrack],
      videoSettings: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
      ])
    videoOutput.videoComposition = composition
    videoOutput.alwaysCopiesSampleData = false
    let videoInput = AVAssetWriterInput(
      mediaType: .video,
      outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264,
        AVVideoWidthKey: args.width,
        AVVideoHeightKey: args.height,
        AVVideoColorPropertiesKey: [
          AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
          AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
          AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
        ],
        AVVideoCompressionPropertiesKey: [
          AVVideoAverageBitRateKey: args.videoBitrate,
          AVVideoExpectedSourceFrameRateKey: frameRate,
          AVVideoMaxKeyFrameIntervalKey: frameRate * 2,
          AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
          AVVideoH264EntropyModeKey: AVVideoH264EntropyModeCABAC,
        ],
      ])
    videoInput.expectsMediaDataInRealTime = false
    guard reader.canAdd(videoOutput), writer.canAdd(videoInput) else {
      throw MediaError.unwritable("the H.264 encoder rejected \(args.width)x\(args.height)")
    }
    reader.add(videoOutput)
    writer.add(videoInput)
    var pumps = [SamplePump(output: videoOutput, input: videoInput, label: "app.mango.media.video")]

    if !audioTracks.isEmpty {
      let channels = args.audioBitrate < 64_000 ? 1 : 2
      let audioOutput = AVAssetReaderAudioMixOutput(
        audioTracks: audioTracks,
        audioSettings: [
          AVFormatIDKey: kAudioFormatLinearPCM,
          AVSampleRateKey: 44_100,
          AVNumberOfChannelsKey: channels,
          AVLinearPCMBitDepthKey: 16,
          AVLinearPCMIsFloatKey: false,
          AVLinearPCMIsBigEndianKey: false,
          AVLinearPCMIsNonInterleaved: false,
        ])
      let audioSettings: [String: Any] = [
        AVFormatIDKey: kAudioFormatMPEG4AAC,
        AVSampleRateKey: 44_100,
        AVNumberOfChannelsKey: channels,
        AVEncoderBitRateKey: args.audioBitrate,
      ]
      guard writer.canApply(outputSettings: audioSettings, forMediaType: .audio) else {
        throw MediaError.unwritable("the AAC encoder rejected \(args.audioBitrate) bps")
      }
      let audioInput = AVAssetWriterInput(mediaType: .audio, outputSettings: audioSettings)
      audioInput.expectsMediaDataInRealTime = false
      guard reader.canAdd(audioOutput), writer.canAdd(audioInput) else {
        throw MediaError.unwritable("the audio track could not be re-encoded")
      }
      reader.add(audioOutput)
      writer.add(audioInput)
      pumps.append(SamplePump(output: audioOutput, input: audioInput, label: "app.mango.media.audio"))
    }

    guard reader.startReading() else {
      throw MediaError.unreadable(reader.error?.localizedDescription ?? "reading did not start")
    }
    guard writer.startWriting() else {
      reader.cancelReading()
      throw MediaError.unwritable(writer.error?.localizedDescription ?? "writing did not start")
    }
    writer.startSession(atSourceTime: .zero)

    await withTaskGroup(of: Bool.self) { group in
      for pump in pumps {
        group.addTask { await pump.run() }
      }
      for await completed in group where !completed {
        reader.cancelReading()
        pumps.forEach { $0.stop(completed: false) }
      }
    }

    if writer.status == .failed {
      reader.cancelReading()
      throw MediaError.unwritable(writer.error?.localizedDescription ?? "writing failed")
    }
    if reader.status == .failed {
      writer.cancelWriting()
      throw MediaError.unreadable(reader.error?.localizedDescription ?? "reading failed")
    }
    await writer.finishWriting()
    guard writer.status == .completed else {
      throw MediaError.unwritable(writer.error?.localizedDescription ?? "writing failed")
    }
    return try await probe(output)
  }

  private static func uprightRect(_ size: CGSize, _ transform: CGAffineTransform) -> CGRect {
    CGRect(origin: .zero, size: size).applying(transform)
  }

  private static func codecName(_ format: CMFormatDescription?) -> String {
    guard let format else { return "unknown" }
    switch CMFormatDescriptionGetMediaSubType(format) {
    case kCMVideoCodecType_H264:
      return "h264"
    case kCMVideoCodecType_HEVC:
      return "hevc"
    case let code:
      let bytes = [24, 16, 8, 0].map { UInt8(truncatingIfNeeded: code >> $0) }
      return String(bytes: bytes, encoding: .ascii)?.trimmingCharacters(in: .whitespaces) ?? "unknown"
    }
  }
}

@_cdecl("init_plugin_mango_media")
public func initPlugin() -> Plugin {
  return MangoMediaPlugin()
}
