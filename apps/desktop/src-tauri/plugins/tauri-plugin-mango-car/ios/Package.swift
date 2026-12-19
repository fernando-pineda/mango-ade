// swift-tools-version:5.5
import PackageDescription

let package = Package(
  name: "tauri-plugin-mango-car",
  platforms: [
    .macOS(.v10_13),
    .iOS(.v14),
  ],
  products: [
    .library(
      name: "tauri-plugin-mango-car",
      type: .static,
      targets: ["tauri-plugin-mango-car"])
  ],
  dependencies: [
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(
      name: "tauri-plugin-mango-car",
      dependencies: [
        .byName(name: "Tauri")
      ],
      path: "Sources")
  ]
)