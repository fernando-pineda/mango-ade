import Foundation
import ObjectiveC
import SwiftRs
import Tauri
import UIKit
import WebKit
import WidgetKit
import os.log

private let appGroup = "group.app.mango.ios"
private let snapshotFile = "widgets-snapshot.json"
private let pendingFile = "pending-actions.json"
private let reloadGraceSeconds = 20.0

private struct SyncArgs: Decodable {
  let snapshot: String
  let places: [String]
  let known: [String]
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

private struct WidgetReloadPayload: Encodable {
  let slug: String?
}

class MangoWidgetsPlugin: Plugin {
  private static weak var shared: MangoWidgetsPlugin?

  private var hookedDelegateClass: AnyClass?
  private var reloadCompletion: ((UIBackgroundFetchResult) -> Void)?
  private var reloadGeneration = 0

  override init() {
    super.init()
    MangoWidgetsPlugin.shared = self
    if let delegateClass = NSClassFromString("AppDelegate") {
      hookAppDelegateClass(delegateClass)
    }
  }

  @objc public override func load(webview: WKWebView) {
    super.load(webview: webview)
    DispatchQueue.main.async { [weak self] in
      guard let delegate = UIApplication.shared.delegate,
        let delegateClass: AnyClass = object_getClass(delegate)
      else {
        return
      }
      self?.hookAppDelegateClass(delegateClass)
    }
  }

  @objc public func syncWidgets(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SyncArgs.self)
    guard let container = containerURL() else {
      invoke.resolve(Synced(status: "unavailable"))
      return
    }
    let known = Set(args.known)
    var status = "written"
    var failure: Error?
    var coordinationError: NSError?
    NSFileCoordinator().coordinate(
      writingItemAt: container.appendingPathComponent(snapshotFile), options: .forMerging,
      writingItemAt: container.appendingPathComponent(pendingFile), options: .forMerging,
      error: &coordinationError
    ) { snapshotURL, pendingURL in
      do {
        let blocked = Set(readArray(pendingURL).compactMap { $0["place"] as? String })
        let places = Set(args.places).subtracting(blocked)
        if places.count < args.places.count { status = "deferred" }
        guard var next = try JSONSerialization.jsonObject(with: Data(args.snapshot.utf8)) as? [String: Any]
        else { throw CocoaError(.coderReadCorrupt) }
        let previous = (try? Data(contentsOf: snapshotURL))
          .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        let kept = (previous?["widgets"] as? [[String: Any]] ?? []).filter {
          let place = $0["place"] as? String ?? ""
          return known.contains(place) && !places.contains(place)
        }
        let fresh = (next["widgets"] as? [[String: Any]] ?? []).filter {
          places.contains($0["place"] as? String ?? "")
        }
        next["widgets"] = kept + fresh
        try JSONSerialization.data(withJSONObject: next).write(to: snapshotURL, options: .atomic)
      } catch {
        failure = error
      }
    }
    if let error = failure ?? coordinationError {
      invoke.reject(error.localizedDescription)
      return
    }
    WidgetCenter.shared.reloadAllTimelines()
    finishReload(.newData)
    invoke.resolve(Synced(status: status))
  }

  @objc public func pendingActions(_ invoke: Invoke) {
    guard let container = containerURL() else {
      invoke.resolve(PendingActions(actions: "[]"))
      return
    }
    var text = "[]"
    var coordinationError: NSError?
    NSFileCoordinator().coordinate(
      readingItemAt: container.appendingPathComponent(pendingFile), options: [],
      error: &coordinationError
    ) { target in
      if let data = try? Data(contentsOf: target), let read = String(data: data, encoding: .utf8) {
        text = read
      }
    }
    if let error = coordinationError {
      os_log("Mango widgets: cannot read actions: %{public}@", error.localizedDescription)
    }
    invoke.resolve(PendingActions(actions: text))
  }

  @objc public func ackPendingActions(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(AckArgs.self)
    guard let container = containerURL() else {
      invoke.resolve()
      return
    }
    let done = Set(args.ids)
    var failure: Error?
    var coordinationError: NSError?
    NSFileCoordinator().coordinate(
      writingItemAt: container.appendingPathComponent(pendingFile), options: .forMerging,
      error: &coordinationError
    ) { target in
      do {
        let left = readArray(target).filter { !done.contains($0["id"] as? String ?? "") }
        if left.isEmpty {
          try? FileManager.default.removeItem(at: target)
        } else {
          try JSONSerialization.data(withJSONObject: left).write(to: target, options: .atomic)
        }
      } catch {
        failure = error
      }
    }
    if let error = failure ?? coordinationError {
      invoke.reject(error.localizedDescription)
      return
    }
    invoke.resolve()
  }

  private func containerURL() -> URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)
  }

  private func hookAppDelegateClass(_ delegateClass: AnyClass) {
    if hookedDelegateClass === delegateClass {
      return
    }
    hookedDelegateClass = delegateClass
    let selector = #selector(
      UIApplicationDelegate.application(_:didReceiveRemoteNotification:fetchCompletionHandler:)
    )
    let existingMethod = class_getInstanceMethod(delegateClass, selector)
    let existingIMP = existingMethod.map { method_getImplementation($0) }
    typealias Completion = @convention(block) (UIBackgroundFetchResult) -> Void
    let block: @convention(block) (AnyObject, UIApplication, NSDictionary, @escaping Completion) -> Void = {
      target, application, userInfo, completion in
      if (userInfo["mango_widget_reload"] as? Bool) == true {
        if let plugin = MangoWidgetsPlugin.shared {
          plugin.handleReload(slug: userInfo["widget_slug"] as? String, completion: completion)
        } else {
          completion(.noData)
        }
        return
      }
      if let existingIMP = existingIMP {
        typealias OriginalFn = @convention(c) (
          AnyObject, Selector, UIApplication, NSDictionary, @escaping Completion
        ) -> Void
        let original = unsafeBitCast(existingIMP, to: OriginalFn.self)
        original(target, selector, application, userInfo, completion)
      } else {
        completion(.noData)
      }
    }
    let newIMP = imp_implementationWithBlock(block)
    if !class_addMethod(delegateClass, selector, newIMP, "v@:@@@?"),
      let method = existingMethod
    {
      method_setImplementation(method, newIMP)
    }
  }

  private func handleReload(slug: String?, completion: @escaping (UIBackgroundFetchResult) -> Void)
  {
    DispatchQueue.main.async {
      self.reloadCompletion?(.noData)
      self.reloadCompletion = completion
      self.reloadGeneration += 1
      let generation = self.reloadGeneration
      try? self.trigger("widgetReload", data: WidgetReloadPayload(slug: slug))
      DispatchQueue.main.asyncAfter(deadline: .now() + reloadGraceSeconds) {
        if self.reloadGeneration == generation { self.finishReload(.noData) }
      }
    }
  }

  private func finishReload(_ result: UIBackgroundFetchResult) {
    DispatchQueue.main.async {
      let completion = self.reloadCompletion
      self.reloadCompletion = nil
      completion?(result)
    }
  }
}

private func readArray(_ url: URL) -> [[String: Any]] {
  (try? Data(contentsOf: url))
    .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [[String: Any]] } ?? []
}

@_cdecl("init_plugin_mango_widgets")
public func initPlugin() -> Plugin {
  return MangoWidgetsPlugin()
}
