import Foundation
import SwiftRs
import Tauri
import UIKit
import WebKit

private struct OpenFileArgs: Decodable {
  let path: String
}

final class MangoOpenPlugin: Plugin, UIDocumentInteractionControllerDelegate {
  private var document: UIDocumentInteractionController?

  @objc public func openFile(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(OpenFileArgs.self)
    let url = URL(fileURLWithPath: args.path)
    DispatchQueue.main.async {
      guard let presenter = self.manager.viewController else {
        invoke.reject("no window to open the file from")
        return
      }
      let document = UIDocumentInteractionController(url: url)
      document.delegate = self
      self.document = document
      if document.presentPreview(animated: true)
        || document.presentOptionsMenu(from: presenter.view.bounds, in: presenter.view, animated: true)
      {
        invoke.resolve()
      } else {
        invoke.reject("no app on this device opens this file")
      }
    }
  }

  func documentInteractionControllerViewControllerForPreview(
    _ controller: UIDocumentInteractionController
  ) -> UIViewController {
    return manager.viewController ?? UIViewController()
  }
}

@_cdecl("init_plugin_mango_open")
public func initPlugin() -> Plugin {
  return MangoOpenPlugin()
}
