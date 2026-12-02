import Foundation
import ObjectiveC
import SwiftRs
import Tauri
import UIKit
import UserNotifications
import WebKit
import os.log

private struct PushTokenPayload: Encodable {
  let token: String
  let environment: String
  let deviceName: String?
}

private struct PushRegistrationErrorPayload: Encodable {
  let message: String
}

private struct PushNotificationPayload: Encodable {
  let kind: String
  let place: String
  let session: UInt64?
  let bot: UInt64?
  let callId: String?
  let botName: String?
  let reason: String?
}

private final class ForwardingNotificationCenterDelegate: NSObject, UNUserNotificationCenterDelegate {
  private let wrappedDelegate: UNUserNotificationCenterDelegate?
  private let onRemoteNotificationTapped: ([AnyHashable: Any]) -> Void

  init(
    wrappedDelegate: UNUserNotificationCenterDelegate?,
    onRemoteNotificationTapped: @escaping ([AnyHashable: Any]) -> Void
  ) {
    self.wrappedDelegate = wrappedDelegate
    self.onRemoteNotificationTapped = onRemoteNotificationTapped
    super.init()
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    if notification.request.trigger is UNPushNotificationTrigger {
      if #available(iOS 14.0, *) {
        completionHandler([.banner, .list, .sound, .badge])
      } else {
        completionHandler([.alert, .sound, .badge])
      }
      return
    }

    if let wrapped = wrappedDelegate,
      wrapped.responds(
        to: #selector(
          UNUserNotificationCenterDelegate.userNotificationCenter(
            _:willPresent:withCompletionHandler:)
        )
      )
    {
      wrapped.userNotificationCenter?(
        center, willPresent: notification, withCompletionHandler: completionHandler)
    } else {
      completionHandler([])
    }
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    if response.notification.request.trigger is UNPushNotificationTrigger {
      if response.actionIdentifier != UNNotificationDismissActionIdentifier {
        onRemoteNotificationTapped(response.notification.request.content.userInfo)
      }
      completionHandler()
      return
    }

    if let wrapped = wrappedDelegate,
      wrapped.responds(
        to: #selector(
          UNUserNotificationCenterDelegate.userNotificationCenter(
            _:didReceive:withCompletionHandler:)
        )
      )
    {
      wrapped.userNotificationCenter?(
        center, didReceive: response, withCompletionHandler: completionHandler)
    } else {
      completionHandler()
    }
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    openSettingsFor notification: UNNotification?
  ) {
    if let wrapped = wrappedDelegate,
      wrapped.responds(
        to: #selector(UNUserNotificationCenterDelegate.userNotificationCenter(_:openSettingsFor:))
      )
    {
      wrapped.userNotificationCenter?(center, openSettingsFor: notification)
    }
  }
}

class MangoPushPlugin: Plugin {
  private static weak var shared: MangoPushPlugin?

  private let stateLock = NSLock()
  private var cachedToken: PushTokenPayload?
  private var pendingNotification: PushNotificationPayload?
  private var notificationDelegateProxy: ForwardingNotificationCenterDelegate?
  private var hookedDelegateClass: AnyClass?
  private var retainedAppDelegate: UIApplicationDelegate?

  override init() {
    super.init()
    MangoPushPlugin.shared = self
    ensureDelegateWrapperInstalled()
    installEarlyAppDelegateHooks()
  }

  @objc public override func load(webview: WKWebView) {
    super.load(webview: webview)
    ensureDelegateWrapperInstalled()
    installAppDelegateHooks()
  }

  @objc public func registerRemoteNotifications(_ invoke: Invoke) {
    DispatchQueue.main.async { [weak self] in
      self?.ensureDelegateWrapperInstalled()
      self?.installAppDelegateHooks()
      UIApplication.shared.registerForRemoteNotifications()
      invoke.resolve()
    }
  }

  @objc public func getPushToken(_ invoke: Invoke) {
    stateLock.lock()
    let token = cachedToken
    stateLock.unlock()

    if let token = token {
      invoke.resolve(token)
    } else {
      invoke.resolve()
    }
  }

  @objc public func getInitialPushNotification(_ invoke: Invoke) {
    stateLock.lock()
    let notification = pendingNotification
    pendingNotification = nil
    stateLock.unlock()

    if let notification = notification {
      invoke.resolve(notification)
    } else {
      invoke.resolve()
    }
  }

  private func ensureDelegateWrapperInstalled() {
    let center = UNUserNotificationCenter.current()
    if let proxy = notificationDelegateProxy, center.delegate === proxy {
      return
    }
    let existing = center.delegate
    let proxy = ForwardingNotificationCenterDelegate(
      wrappedDelegate: existing,
      onRemoteNotificationTapped: { [weak self] userInfo in
        self?.handleRemoteNotificationTap(userInfo: userInfo)
      }
    )
    notificationDelegateProxy = proxy
    center.delegate = proxy
  }

  private func installEarlyAppDelegateHooks() {
    guard let delegateClass = NSClassFromString("AppDelegate") else {
      return
    }
    hookAppDelegateClass(delegateClass)
  }

  private func installAppDelegateHooks() {
    guard Thread.isMainThread else {
      DispatchQueue.main.async { [weak self] in
        self?.installAppDelegateHooks()
      }
      return
    }
    guard let delegate = UIApplication.shared.delegate,
      let delegateClass: AnyClass = object_getClass(delegate)
    else {
      return
    }
    if hookedDelegateClass === delegateClass {
      return
    }

    hookAppDelegateClass(delegateClass)
    retainedAppDelegate = delegate
    UIApplication.shared.delegate = nil
    UIApplication.shared.delegate = delegate
  }

  private func hookAppDelegateClass(_ delegateClass: AnyClass) {
    if hookedDelegateClass === delegateClass {
      return
    }
    hookedDelegateClass = delegateClass
    hookDidRegisterForRemoteNotifications(on: delegateClass)
    hookDidFailToRegisterForRemoteNotifications(on: delegateClass)
  }

  private func hookDidRegisterForRemoteNotifications(on delegateClass: AnyClass) {
    let selector = #selector(
      UIApplicationDelegate.application(_:didRegisterForRemoteNotificationsWithDeviceToken:)
    )
    let existingMethod = class_getInstanceMethod(delegateClass, selector)
    let existingIMP = existingMethod.map { method_getImplementation($0) }

    let block: @convention(block) (AnyObject, UIApplication, NSData) -> Void = {
      target, application, deviceToken in
      if let existingIMP = existingIMP {
        typealias OriginalFn = @convention(c) (AnyObject, Selector, UIApplication, NSData) -> Void
        let original = unsafeBitCast(existingIMP, to: OriginalFn.self)
        original(target, selector, application, deviceToken)
      }
      MangoPushPlugin.shared?.handleDeviceToken(deviceToken as Data)
    }

    let newIMP = imp_implementationWithBlock(block)
    if !class_addMethod(delegateClass, selector, newIMP, "v@:@@"),
      let method = existingMethod
    {
      method_setImplementation(method, newIMP)
    }
  }

  private func hookDidFailToRegisterForRemoteNotifications(on delegateClass: AnyClass) {
    let selector = #selector(
      UIApplicationDelegate.application(_:didFailToRegisterForRemoteNotificationsWithError:)
    )
    let existingMethod = class_getInstanceMethod(delegateClass, selector)
    let existingIMP = existingMethod.map { method_getImplementation($0) }

    let block: @convention(block) (AnyObject, UIApplication, NSError) -> Void = {
      target, application, error in
      if let existingIMP = existingIMP {
        typealias OriginalFn = @convention(c) (AnyObject, Selector, UIApplication, NSError) -> Void
        let original = unsafeBitCast(existingIMP, to: OriginalFn.self)
        original(target, selector, application, error)
      }
      MangoPushPlugin.shared?.handleRegistrationError(error as Error)
    }

    let newIMP = imp_implementationWithBlock(block)
    if !class_addMethod(delegateClass, selector, newIMP, "v@:@@"),
      let method = existingMethod
    {
      method_setImplementation(method, newIMP)
    }
  }

  private func handleDeviceToken(_ deviceToken: Data) {
    let token = deviceToken.map { String(format: "%02x", $0) }.joined()
    let environment = detectPushEnvironment()
    let rawDeviceName = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
    let payload = PushTokenPayload(
      token: token,
      environment: environment,
      deviceName: rawDeviceName.isEmpty ? nil : rawDeviceName
    )

    stateLock.lock()
    cachedToken = payload
    stateLock.unlock()

    try? self.trigger("pushToken", data: payload)
  }

  private func handleRegistrationError(_ error: Error) {
    os_log(
      "MangoPush failed to register for remote notifications: %{public}@",
      type: .error,
      error.localizedDescription
    )
    try? self.trigger(
      "pushRegistrationError",
      data: PushRegistrationErrorPayload(message: error.localizedDescription)
    )
  }

  private func handleRemoteNotificationTap(userInfo: [AnyHashable: Any]) {
    guard let payload = parsePushPayload(userInfo: userInfo) else { return }

    stateLock.lock()
    pendingNotification = payload
    stateLock.unlock()

    try? self.trigger("pushNotificationTapped", data: payload)
  }

  private func parsePushPayload(userInfo: [AnyHashable: Any]) -> PushNotificationPayload? {
    guard let kind = userInfo["kind"] as? String,
      kind == "agent" || kind == "bot" || kind == "call"
    else {
      return nil
    }
    let place =
      (userInfo["place"] as? String)
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .flatMap { $0.isEmpty ? nil : $0 } ?? "host"
    let session = extractUInt64(userInfo["session"])
    let bot = extractUInt64(userInfo["bot"])
    let callId =
      (userInfo["call_id"] as? String)
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .flatMap { $0.isEmpty ? nil : $0 }
    let botName =
      (userInfo["bot_name"] as? String)
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .flatMap { $0.isEmpty ? nil : $0 }
    let reason =
      (userInfo["reason"] as? String)
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .flatMap { $0.isEmpty ? nil : $0 }

    if kind == "agent" && session == nil {
      return nil
    }
    if (kind == "bot" || kind == "call") && bot == nil {
      return nil
    }

    return PushNotificationPayload(
      kind: kind,
      place: place,
      session: session,
      bot: bot,
      callId: callId,
      botName: botName,
      reason: reason
    )
  }

  private func extractUInt64(_ value: Any?) -> UInt64? {
    if let number = value as? NSNumber {
      if CFGetTypeID(number) == CFBooleanGetTypeID() {
        return nil
      }
      let intVal = number.int64Value
      return intVal >= 0 ? UInt64(intVal) : nil
    }
    if let u64 = value as? UInt64 {
      return u64
    }
    if let intVal = value as? Int, intVal >= 0 {
      return UInt64(intVal)
    }
    if let str = value as? String {
      return UInt64(str)
    }
    return nil
  }

  private func detectPushEnvironment() -> String {
    if let profilePath = Bundle.main.path(forResource: "embedded", ofType: "mobileprovision"),
      let profileData = try? Data(contentsOf: URL(fileURLWithPath: profilePath)),
      let content = String(data: profileData, encoding: .isoLatin1),
      let start = content.range(of: "<plist"),
      let end = content.range(of: "</plist>")
    {
      let plistSubstring = content[start.lowerBound..<end.upperBound]
      if let plistData = String(plistSubstring).data(using: .utf8),
        let plist = try? PropertyListSerialization.propertyList(
          from: plistData, options: [], format: nil
        ) as? [String: Any],
        let entitlements = plist["Entitlements"] as? [String: Any],
        let apsEnv = entitlements["aps-environment"] as? String
      {
        if apsEnv == "development" {
          return "sandbox"
        }
        if apsEnv == "production" {
          return "production"
        }
      }
    }

    #if DEBUG
    return "sandbox"
    #else
    return "production"
    #endif
  }
}

@_cdecl("init_plugin_mango_push")
public func initPlugin() -> Plugin {
  return MangoPushPlugin()
}