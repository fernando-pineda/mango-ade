// swift-tools-version:5.5
import PackageDescription

let package = Package(
  name: "tauri-plugin-mango-open",
  platforms: [
    .macOS(.v10_13),
    .iOS(.v13),
  ],
  products: [
    .library(
      name: "tauri-plugin-mango-open",
      type: .static,
      targets: ["tauri-plugin-mango-open"])
  ],
  dependencies: [
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(
      name: "tauri-plugin-mango-open",
      dependencies: [
        .byName(name: "Tauri")
      ],
      path: "Sources")
  ]
)