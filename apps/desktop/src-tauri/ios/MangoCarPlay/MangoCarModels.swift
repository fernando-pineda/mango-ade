import AVFoundation
import Foundation
import UIKit
import os.log

struct CarSnapshot: Decodable {
  let version: Int
  let updatedAtMs: Double
  let agents: [CarAgent]
  let channels: [CarChannel]
  let voice: CarVoice?

  static let empty = CarSnapshot(version: 1, updatedAtMs: 0, agents: [], channels: [], voice: nil)
}

struct CarAvatar: Decodable, Hashable {
  let shape: String
  let color: String
}

struct CarAgent: Decodable {
  let place: String
  let bot: Int
  let name: String
  let avatar: CarAvatar
  let section: String
  let status: String
  let subtitle: String
  let reply: String?

  var key: String { "\(place):\(bot)" }
  var needsYou: Bool { status == "needsYou" }
}

struct CarChannel: Decodable {
  let place: String
  let group: Int
  let name: String
  let members: Int
  let subtitle: String
}

struct CarVoice: Decodable, Equatable {
  let place: String
  let bot: Int
  let phase: String

  var active: Bool { phase == "connecting" || phase == "live" }
}

enum CarActionKind: String {
  case voice
  case endVoice
  case approve
  case hold
  case refresh
}

enum CarStore {
  static let snapshotChanged = Notification.Name("app.mango.car.snapshot")
  private static let actionQueued = Notification.Name("app.mango.car.action")
  private static let folder = "MangoCar"
  private static let snapshotFile = "car-snapshot.json"
  private static let actionsFile = "car-actions.json"

  static func snapshot() -> CarSnapshot {
    guard let url = url(snapshotFile), let data = try? Data(contentsOf: url) else { return .empty }
    do {
      return try JSONDecoder().decode(CarSnapshot.self, from: data)
    } catch {
      os_log("Mango CarPlay: unreadable snapshot: %{public}@", error.localizedDescription)
      return .empty
    }
  }

  static func enqueue(_ kind: CarActionKind, place: String, bot: Int) {
    guard let url = url(actionsFile) else { return }
    var queue = (try? Data(contentsOf: url))
      .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [[String: Any]] } ?? []
    queue.append([
      "id": UUID().uuidString,
      "kind": kind.rawValue,
      "place": place,
      "bot": bot,
      "atMs": Int64(Date().timeIntervalSince1970 * 1000),
    ])
    do {
      try JSONSerialization.data(withJSONObject: queue).write(to: url, options: .atomic)
      NotificationCenter.default.post(name: actionQueued, object: nil)
    } catch {
      os_log("Mango CarPlay: cannot queue %{public}@: %{public}@", kind.rawValue, error.localizedDescription)
    }
  }

  private static func url(_ file: String) -> URL? {
    guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
    else { return nil }
    let directory = support.appendingPathComponent(folder, isDirectory: true)
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    return directory.appendingPathComponent(file)
  }
}

enum CarAudio {
  private static let attempts = 5
  private static var active = false
  private static var retry: DispatchWorkItem?

  static func activate() {
    retry?.cancel()
    retry = nil
    guard !active else { return }
    let session = AVAudioSession.sharedInstance()
    do {
      try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.duckOthers])
      try session.setActive(true)
      active = true
    } catch {
      os_log("Mango CarPlay: cannot start the audio session: %{public}@", error.localizedDescription)
    }
  }

  static func release(attempt: Int = 1) {
    guard active else { return }
    do {
      try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
      active = false
    } catch {
      guard attempt < attempts else {
        os_log("Mango CarPlay: cannot release the audio session: %{public}@", error.localizedDescription)
        active = false
        return
      }
      let next = DispatchWorkItem { release(attempt: attempt + 1) }
      retry = next
      DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: next)
    }
  }
}

enum CarAvatars {
  private static var cache: [CarAvatar: UIImage] = [:]

  static func image(_ avatar: CarAvatar, size: CGSize, scale: CGFloat) -> UIImage? {
    if let cached = cache[avatar] { return cached }
    let pixels = Int(max(size.width, size.height) * scale)
    guard let data = AgentAvatarRenderer.pngData(shape: avatar.shape, color: avatar.color, size: pixels),
      let image = UIImage(data: data, scale: scale)
    else { return nil }
    cache[avatar] = image
    return image
  }
}
