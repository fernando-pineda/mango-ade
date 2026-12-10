// swift-tools-version:5.5
import PackageDescription

let package = Package(
  name: "tauri-plugin-mango-media",
  platforms: [
    .macOS(.v10_13),
    .iOS(.v15),
  ],
  products: [
    .library(
      name: "tauri-plugin-mango-media",
      type: .static,
      targets: ["tauri-plugin-mango-media"])
  ],
  dependencies: [
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(
      name: "tauri-plugin-mango-media",
      dependencies: [
        .byName(name: "Tauri")
      ],
      path: "Sources")
  ]
)