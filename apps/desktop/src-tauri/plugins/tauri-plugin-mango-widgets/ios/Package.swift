// swift-tools-version:5.5
import PackageDescription

let package = Package(
  name: "tauri-plugin-mango-widgets",
  platforms: [
    .macOS(.v10_13),
    .iOS(.v14),
  ],
  products: [
    .library(
      name: "tauri-plugin-mango-widgets",
      type: .static,
      targets: ["tauri-plugin-mango-widgets"])
  ],
  dependencies: [
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(
      name: "tauri-plugin-mango-widgets",
      dependencies: [
        .byName(name: "Tauri")
      ],
      path: "Sources")
  ]
)