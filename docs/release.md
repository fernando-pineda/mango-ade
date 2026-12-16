# Release Process

## Mandatory README Gate

Every release MUST update `README.md` and all relevant package READMEs (`tools/README.md`, `apps/launch-video/README.md`, or any other changed package) in the same release PR or commit **before** creating a tag or publishing. This applies to every release surface:

- GitHub releases (`v*` tags)
- Workspace or package version bumps
- `@mango-ade/tools` npm publishes
- macOS desktop app bundles (`Mango.app`)
- iOS TestFlight uploads

If a release changes CLI flags, installer options, supported providers, tools, bot capabilities, or repository layout, those READMEs must reflect the verified behavior in the codebase before release.

## Version Manifests and Synced Docs

| Release Target | Version Manifests | READMEs Required |
| --- | --- | --- |
| Mango ADE (`vX.Y.Z`) | `Cargo.toml` (`[workspace.package].version`), `Cargo.lock`, `apps/desktop/package.json`, `apps/desktop/src-tauri/tauri.conf.json`, `apps/desktop/src-tauri/tauri.ios.conf.json`, `apps/desktop/src-tauri/tauri.android.conf.json` | `README.md` (and `tools/README.md` if `tools/` changed) |
| `@mango-ade/tools` (`X.Y.Z`) | `tools/package.json` | `tools/README.md` and `README.md` (`mango-tools X.Y.Z` banner and updated reference) |
| Other packages | Package manifest (for example `apps/launch-video/package.json`) | That package's `README.md` and root `README.md` if user-facing behavior changed |

## Pre-Tag / Pre-Publish Checks

Run these gates from the repository root before tagging or publishing:

```bash
./scripts/release-check
./scripts/release-check --against origin/develop   # on a release branch/PR
./scripts/check
bun test                                           # inside tools/ when tools/ changed
```

`./scripts/release-check` verifies:

- Required documentation exists (`README.md`, `tools/README.md`, `docs/release.md`).
- Workspace versions match across `Cargo.toml`, `apps/desktop/package.json`, `apps/desktop/src-tauri/tauri.conf.json`, `apps/desktop/src-tauri/tauri.ios.conf.json`, and `apps/desktop/src-tauri/tauri.android.conf.json`.
- `tools/package.json` version matches the `mango-tools <version>` banner in both `README.md` and `tools/README.md`.
- With `--against <ref>`, any release manifest change includes the corresponding README updates.

## Release Workflows

### 1. Mango ADE GitHub Release (`vX.Y.Z`) and macOS Desktop

1. Bump the version across `Cargo.toml`, `Cargo.lock`, `apps/desktop/package.json`, `apps/desktop/src-tauri/tauri.conf.json`, `apps/desktop/src-tauri/tauri.ios.conf.json`, and `apps/desktop/src-tauri/tauri.android.conf.json`.
2. Update `README.md` (and `tools/README.md` if `tools/` changed).
3. Run `./scripts/release-check --against origin/develop` and `./scripts/check`.
4. Merge to `develop` and wait for `.github/workflows/check.yml` (and `check-macos.yml` when triggered) to pass.
5. Tag and push `vX.Y.Z` to trigger `.github/workflows/release.yml`, which asserts `v$version == $GITHUB_REF_NAME`, builds `mango-linux-x86_64`, `mango-macos-aarch64`, and `Mango-macos-aarch64.app.zip` (via `apps/desktop/scripts/bundle`), packs `tools/` into `mango-tools.tgz` (which `install.sh` installs), computes SHA-256 checksums, and creates the GitHub Release with `skill/mango/SKILL.md`. A release built by hand must attach `mango-tools.tgz` too (`cd tools && npm pack`, renamed), or `install.sh` fails at the tools step.

For a local macOS bundle build:

```bash
pnpm --dir apps/desktop install --frozen-lockfile
pnpm --dir apps/desktop bundle
```

### 2. iOS Companion TestFlight

From a macOS checkout with Xcode, Rust iOS targets, and App Store Connect credentials (`ASC_KEY_ID`, `ASC_ISSUER_ID`, optional `ASC_KEY_PATH` and `IOS_BUILD_NUMBER`):

1. Ensure version bumps in `apps/desktop/src-tauri/tauri.ios.conf.json` and `README.md` updates are committed and `./scripts/release-check` passes.
2. Upload via:

```bash
pnpm --dir apps/desktop ios:testflight
```

### 3. Android APK

From a Linux or macOS checkout with the Android SDK, NDK, JDK 21 and the `aarch64-linux-android` Rust target, build and sign the release APK with `pnpm --dir apps/desktop android:build --out <dir>`. See [`docs/android.md`](android.md) for prerequisites, signing and the checks the script runs. The release workflow does not build it: attach `Mango-X.Y.Z-android-release.apk` to the GitHub Release by hand and include it in `SHA256SUMS.txt`.

### 4. `@mango-ade/tools` npm Publish

1. Bump `tools/package.json` (`version`).
2. Update `tools/README.md` and `README.md` (including the `mango-tools X.Y.Z` banner in both files).
3. Run `./scripts/release-check` and `bun test` inside `tools/`.
4. Commit and merge before publishing, then run `npm publish --access public` from `tools/` (its `prepack` / `postpack` scripts stage `skill/mango/SKILL.md` and `LICENSE`).