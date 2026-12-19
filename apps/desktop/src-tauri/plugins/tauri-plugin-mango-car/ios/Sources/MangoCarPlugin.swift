import Foundation
import ObjectiveC
import SwiftRs
import Tauri
import UIKit
import WebKit
import os.log

private let carRole = "CPTemplateApplicationSceneSessionRoleApplication"
private let storeFolder = "MangoCar"
private let snapshotFile = "car-snapshot.json"
private let actionsFile = "car-actions.json"
private let snapshotChanged = Notification.Name("app.mango.car.snapshot")
private let actionQueued = Notification.Name("app.mango.car.action")

private struct SyncArgs: Decodable {
  let snapshot: String
}

private struct AckArgs: Decodable {
  let ids: [String]
}

private struct Synced: Encodable {
  let status: String
}

private struct PendingActions: Encodable {
  let actions: String
}

private struct ActionSignal: Encodable {}

class MangoCarPlugin: Plugin {
  private var hookedDelegateClass: AnyClass?
  private var actionObserver: NSObjectProtocol?

  override init() {
    super.init()
    guard carSceneConfiguration() != nil else { return }
    if let snapshot = storeURL()?.appendingPathComponent(snapshotFile) {
      try? FileManager.default.removeItem(at: snapshot)
    }
    if let delegateClass = NSClassFromString("AppDelegate") {
      hookAppDelegateClass(delegateClass)
    }
    actionObserver = NotificationCenter.default.addObserver(
      forName: actionQueued, object: nil, queue: .main
    ) { [weak self] _ in
      try? self?.trigger("carAction", data: ActionSignal())
    }
  }

  deinit {
    if let actionObserver { NotificationCenter.default.removeObserver(actionObserver) }
  }

  @objc public override func load(webview: WKWebView) {
    super.load(webview: webview)
    guard carSceneConfiguration() != nil else { return }
    DispatchQueue.main.async { [weak self] in
      guard let delegate = UIApplication.shared.delegate,
        let delegateClass: AnyClass = object_getClass(delegate)
      else {
        return
      }
      self?.hookAppDelegateClass(delegateClass)
    }
  }

  @objc public func syncCar(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SyncArgs.self)
    guard carSceneConfiguration() != nil, let folder = storeURL() else {
      invoke.resolve(Synced(status: "unavailable"))
      return
    }
    DispatchQueue.main.async {
      do {
        try Data(args.snapshot.utf8).write(to: folder.appendingPathComponent(snapshotFile), options: .atomic)
        NotificationCenter.default.post(name: snapshotChanged, object: nil)
        invoke.resolve(Synced(status: "written"))
      } catch {
        invoke.reject(error.localizedDescription)
      }
    }
  }

  @objc public func pendingActions(_ invoke: Invoke) {
    DispatchQueue.main.async {
      let text = storeURL()
        .flatMap { try? Data(contentsOf: $0.appendingPathComponent(actionsFile)) }
        .flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
      invoke.resolve(PendingActions(actions: text))
    }
  }

  @objc public func ackActions(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(AckArgs.self)
    let done = Set(args.ids)
    DispatchQueue.main.async {
      guard let target = storeURL()?.appendingPathComponent(actionsFile) else {
        invoke.resolve()
        return
      }
      do {
        let left = readArray(target).filter { !done.contains($0["id"] as? String ?? "") }
        if left.isEmpty {
          try? FileManager.default.removeItem(at: target)
        } else {
          try JSONSerialization.data(withJSONObject: left).write(to: target, options: .atomic)
        }
        invoke.resolve()
      } catch {
        invoke.reject(error.localizedDescription)
      }
    }
  }

  private func hookAppDelegateClass(_ delegateClass: AnyClass) {
    if hookedDelegateClass === delegateClass {
      return
    }
    hookedDelegateClass = delegateClass
    let selector = #selector(
      UIApplicationDelegate.application(_:configurationForConnecting:options:)
    )
    let existingMethod = class_getInstanceMethod(delegateClass, selector)
    let existingIMP = existingMethod.map { method_getImplementation($0) }
    let block: @convention(block) (AnyObject, UIApplication, UISceneSession, UIScene.ConnectionOptions)
      -> UISceneConfiguration = { target, application, session, options in
        if session.role.rawValue == carRole, let car = carSceneConfiguration() {
          let configuration = UISceneConfiguration(
            name: car["UISceneConfigurationName"] as? String, sessionRole: session.role)
          configuration.delegateClass = (car["UISceneDelegateClassName"] as? String).flatMap(NSClassFromString)
          configuration.sceneClass = (car["UISceneClassName"] as? String).flatMap(NSClassFromString)
          return configuration
        }
        if let existingIMP {
          typealias OriginalFn = @convention(c) (
            AnyObject, Selector, UIApplication, UISceneSession, UIScene.ConnectionOptions
          ) -> UISceneConfiguration
          return unsafeBitCast(existingIMP, to: OriginalFn.self)(target, selector, application, session, options)
        }
        return UISceneConfiguration(name: nil, sessionRole: session.role)
      }
    let newIMP = imp_implementationWithBlock(block)
    if !class_addMethod(delegateClass, selector, newIMP, "@@:@@@"), let method = existingMethod {
      method_setImplementation(method, newIMP)
    }
  }
}

private func carSceneConfiguration() -> [String: Any]? {
  guard let manifest = Bundle.main.object(forInfoDictionaryKey: "UIApplicationSceneManifest") as? [String: Any],
    let configurations = manifest["UISceneConfigurations"] as? [String: Any]
  else {
    return nil
  }
  return (configurations[carRole] as? [[String: Any]])?.first
}

private func storeURL() -> URL? {
  guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
  else { return nil }
  let folder = support.appendingPathComponent(storeFolder, isDirectory: true)
  do {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  } catch {
    os_log("Mango car: cannot create the store: %{public}@", error.localizedDescription)
    return nil
  }
  return folder
}

private func readArray(_ url: URL) -> [[String: Any]] {
  (try? Data(contentsOf: url))
    .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [[String: Any]] } ?? []
}

@_cdecl("init_plugin_mango_car")
public func initPlugin() -> Plugin {
  return MangoCarPlugin()
}
