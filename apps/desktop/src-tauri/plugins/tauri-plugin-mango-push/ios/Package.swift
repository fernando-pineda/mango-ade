// swift-tools-version:5.5
import PackageDescription

let package = Package(
  name: "tauri-plugin-mango-push",
  platforms: [
    .macOS(.v10_13),
    .iOS(.v13),
  ],
  products: [
    .library(
      name: "tauri-plugin-mango-push",
      type: .static,
      targets: ["tauri-plugin-mango-push"])
  ],
  dependencies: [
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(
      name: "tauri-plugin-mango-push",
      dependencies: [
        .byName(name: "Tauri")
      ],
      path: "Sources")
  ]
)