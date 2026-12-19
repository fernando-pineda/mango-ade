import json
import pathlib
import plistlib
import re
import shutil
import subprocess
import sys

APP_GROUP = "group.app.mango.ios"
APP_GROUPS_KEY = "com.apple.security.application-groups"
COMMUNICATION_KEY = "com.apple.developer.usernotifications.communication"
CARPLAY_KEY = "com.apple.developer.carplay-voice-based-conversation"
ENTITLEMENTS_REL = "mango-desktop_iOS/Mango.ios.entitlements"
INFO_REL = "mango-desktop_iOS/Info.plist"
SCENE_MANIFEST = "UIApplicationSceneManifest"
CARPLAY_ROLE = "CPTemplateApplicationSceneSessionRoleApplication"
CARPLAY_TARGET = "MangoCarPlay"
AVATAR_RENDERER = "MangoNotificationService/AgentAvatarRenderer.swift"
CARPLAY_SCENES = {
    "UIApplicationSupportsMultipleScenes": True,
    "UISceneConfigurations": {
        "UIWindowSceneSessionRoleApplication": [
            {
                "UISceneClassName": "UIWindowScene",
                "UISceneConfigurationName": "Default Configuration",
                "UISceneDelegateClassName": "TaoSceneDelegate",
            }
        ],
        CARPLAY_ROLE: [
            {
                "UISceneClassName": "CPTemplateApplicationScene",
                "UISceneConfigurationName": "CarPlay",
                "UISceneDelegateClassName": "MangoCarPlaySceneDelegate",
            }
        ],
    },
}


def xcodegen(apple_dir):
    subprocess.run(["xcodegen", "generate", "--spec", "project.yml"], cwd=apple_dir, check=True)


def entitlements(src, apple_dir, aps_env, communication, app_group, carplay):
    src = pathlib.Path(src).resolve()
    apple_dir = pathlib.Path(apple_dir).resolve()
    aps_env = aps_env.strip()
    target_dir = apple_dir / "mango-desktop_iOS"
    target_dir.mkdir(parents=True, exist_ok=True)

    with src.open("rb") as fh:
        values = plistlib.load(fh)

    if aps_env:
        if aps_env not in ("development", "production"):
            raise SystemExit(f"invalid IOS_APS_ENVIRONMENT: {aps_env!r}")
        values["aps-environment"] = aps_env

    if "aps-environment" not in values:
        raise SystemExit(f"{src} missing aps-environment key")

    if communication:
        values[COMMUNICATION_KEY] = True
    if app_group:
        values[APP_GROUPS_KEY] = [APP_GROUP]
    if carplay:
        values[CARPLAY_KEY] = True

    dst = target_dir / "Mango.ios.entitlements"
    with dst.open("wb") as fh:
        plistlib.dump(values, fh, fmt=plistlib.FMT_XML)

    default_entitlements = target_dir / "mango-desktop_iOS.entitlements"
    if default_entitlements.exists():
        with default_entitlements.open("rb") as fh:
            existing = plistlib.load(fh)
        existing.update(values)
        if not communication:
            existing.pop(COMMUNICATION_KEY, None)
        if not app_group:
            existing.pop(APP_GROUPS_KEY, None)
        if not carplay:
            existing.pop(CARPLAY_KEY, None)
        with default_entitlements.open("wb") as fh:
            plistlib.dump(existing, fh, fmt=plistlib.FMT_XML)

    project_yml = apple_dir / "project.yml"
    if project_yml.exists():
        wire_project_entitlements(project_yml)

    for pbxproj in sorted(apple_dir.glob("*.xcodeproj/project.pbxproj")):
        patch_pbxproj(pbxproj, ENTITLEMENTS_REL)


def wire_project_entitlements(project_yml):
    lines = project_yml.read_text(encoding="utf-8").splitlines(keepends=True)
    updated_yml = False
    in_ios_target = False
    ios_indent = None
    for idx, line in enumerate(lines):
        stripped = line.lstrip(" ")
        indent = len(line) - len(stripped)
        if re.match(r"^mango-desktop_iOS:\s*$", stripped):
            in_ios_target = True
            ios_indent = indent
            continue
        if in_ios_target and stripped and not stripped.startswith("#") and indent <= ios_indent:
            in_ios_target = False
        if in_ios_target and re.match(r"^CODE_SIGN_ENTITLEMENTS\s*:", stripped):
            lines[idx] = f'{" " * indent}CODE_SIGN_ENTITLEMENTS: {ENTITLEMENTS_REL}\n'
            updated_yml = True
            break
    if not updated_yml:
        in_ios_target = False
        in_settings = False
        ios_indent = None
        settings_indent = None
        for idx, line in enumerate(lines):
            stripped = line.lstrip(" ")
            indent = len(line) - len(stripped)
            if re.match(r"^mango-desktop_iOS:\s*$", stripped):
                in_ios_target = True
                ios_indent = indent
                continue
            if in_ios_target and stripped and not stripped.startswith("#") and indent <= ios_indent:
                break
            if in_ios_target and re.match(r"^settings:\s*$", stripped):
                in_settings = True
                settings_indent = indent
                continue
            if in_settings and stripped and not stripped.startswith("#") and indent <= settings_indent:
                in_settings = False
            if in_settings and re.match(r"^base:\s*$", stripped):
                lines.insert(idx + 1, f'{" " * (indent + 2)}CODE_SIGN_ENTITLEMENTS: {ENTITLEMENTS_REL}\n')
                updated_yml = True
                break
    if not updated_yml:
        raise SystemExit(f"unable to wire CODE_SIGN_ENTITLEMENTS in {project_yml}")
    project_yml.write_text("".join(lines), encoding="utf-8")


def patch_pbxproj(pbxproj_path, rel_path):
    text = pbxproj_path.read_text(encoding="utf-8")
    patched_blocks = 0

    def patch_block(match):
        nonlocal patched_blocks
        block = match.group(0)
        info_match = re.search(
            r'^([ \t]*)INFOPLIST_FILE\s*=\s*"?mango-desktop_iOS/Info\.plist"?;\s*$',
            block,
            re.MULTILINE,
        )
        if not info_match:
            return block
        patched_blocks += 1
        indent = info_match.group(1)
        if re.search(r'^\s*CODE_SIGN_ENTITLEMENTS\s*=', block, re.MULTILINE):
            return re.sub(
                r'^([ \t]*)CODE_SIGN_ENTITLEMENTS\s*=\s*[^;]+;',
                rf'\1CODE_SIGN_ENTITLEMENTS = "{rel_path}";',
                block,
                count=1,
                flags=re.MULTILINE,
            )
        line_end = info_match.end()
        return (
            block[:line_end]
            + f'\n{indent}CODE_SIGN_ENTITLEMENTS = "{rel_path}";'
            + block[line_end:]
        )

    updated_text = re.sub(r'buildSettings\s*=\s*\{[^}]*\};', patch_block, text, flags=re.DOTALL)
    if patched_blocks == 0:
        raise SystemExit(f"unable to locate mango-desktop_iOS buildSettings in {pbxproj_path}")
    pbxproj_path.write_text(updated_text, encoding="utf-8")


def extension(source, apple_dir, build_number, ios_conf, team, enabled, bundle_id, deployment_target, generate=xcodegen):
    source = pathlib.Path(source).resolve()
    apple_dir = pathlib.Path(apple_dir).resolve()
    with open(ios_conf, "r", encoding="utf-8") as fh:
        ios_config = json.load(fh)
    team = team.strip() or ios_config.get("bundle", {}).get("iOS", {}).get("developmentTeam", "")

    target_name = source.name
    target_dir = apple_dir / target_name
    project_yml = apple_dir / "project.yml"
    original = project_yml.read_text(encoding="utf-8")
    text = re.sub(rf"^  {target_name}:[ \t]*\n(?:(?! {{0,2}}\S).*\n)*", "", original, flags=re.MULTILINE)
    text = re.sub(rf"^      - target: {target_name}[ \t]*\n", "", text, flags=re.MULTILINE)
    shutil.rmtree(target_dir, ignore_errors=True)

    if enabled:
        shutil.copytree(source, target_dir)
        info_path = target_dir / "Info.plist"
        with info_path.open("rb") as fh:
            info = plistlib.load(fh)
        info["CFBundleShortVersionString"] = ios_config["version"]
        info["CFBundleVersion"] = build_number
        with info_path.open("wb") as fh:
            plistlib.dump(info, fh, fmt=plistlib.FMT_XML)
        team_line = f"        DEVELOPMENT_TEAM: {team}\n" if team else ""
        entitlements_file = f"{target_name}.entitlements"
        entitlements_line = (
            f"        CODE_SIGN_ENTITLEMENTS: {target_name}/{entitlements_file}\n"
            if (source / entitlements_file).exists()
            else ""
        )
        target = (
            f"  {target_name}:\n"
            "    type: app-extension\n"
            "    platform: iOS\n"
            f"    deploymentTarget: \"{deployment_target}\"\n"
            "    sources:\n"
            f"      - path: {target_name}\n"
            "        excludes: [\"Info.plist\", \"*.entitlements\"]\n"
            "    settings:\n"
            "      base:\n"
            f"        PRODUCT_NAME: {target_name}\n"
            f"        PRODUCT_BUNDLE_IDENTIFIER: {bundle_id}\n"
            f"        INFOPLIST_FILE: {target_name}/Info.plist\n"
            "        SWIFT_VERSION: \"5.0\"\n"
            "        TARGETED_DEVICE_FAMILY: \"1,2\"\n"
            + entitlements_line
            + team_line
        )
        text, added = re.subn(r"^targets:[ \t]*\n", lambda match: match.group(0) + target, text, count=1, flags=re.MULTILINE)
        if added != 1:
            raise SystemExit(f"unable to add {target_name} to {project_yml}")
        text, embedded = re.subn(
            r"^(  mango-desktop_iOS:[ \t]*\n(?:(?! {0,2}\S).*\n)*?    dependencies:[ \t]*\n)",
            lambda match: match.group(1) + f"      - target: {target_name}\n",
            text,
            count=1,
            flags=re.MULTILINE,
        )
        if embedded != 1:
            raise SystemExit(f"unable to embed {target_name} in mango-desktop_iOS ({project_yml})")

    if text != original:
        project_yml.write_text(text, encoding="utf-8")
        generate(apple_dir)


def carplay(ios_dir, apple_dir, enabled, generate=xcodegen):
    ios_dir = pathlib.Path(ios_dir).resolve()
    apple_dir = pathlib.Path(apple_dir).resolve()
    target_dir = apple_dir / CARPLAY_TARGET
    project_yml = apple_dir / "project.yml"
    original = project_yml.read_text(encoding="utf-8")
    text = re.sub(rf"^      - path: {CARPLAY_TARGET}[ \t]*\n", "", original, flags=re.MULTILINE)
    shutil.rmtree(target_dir, ignore_errors=True)

    if enabled:
        shutil.copytree(ios_dir / CARPLAY_TARGET, target_dir)
        shutil.copy2(ios_dir / AVATAR_RENDERER, target_dir)
        text, added = re.subn(
            r"^(  mango-desktop_iOS:[ \t]*\n(?:(?! {0,2}\S).*\n)*?    sources:[ \t]*\n)",
            lambda match: match.group(1) + f"      - path: {CARPLAY_TARGET}\n",
            text,
            count=1,
            flags=re.MULTILINE,
        )
        if added != 1:
            raise SystemExit(f"unable to add {CARPLAY_TARGET} sources to mango-desktop_iOS ({project_yml})")

    if text != original:
        project_yml.write_text(text, encoding="utf-8")
    if enabled or text != original:
        generate(apple_dir)

    info_path = apple_dir / INFO_REL
    if not info_path.exists():
        if enabled:
            raise SystemExit(f"missing {info_path}")
        return
    with info_path.open("rb") as fh:
        info = plistlib.load(fh)
    if enabled:
        info[SCENE_MANIFEST] = CARPLAY_SCENES
    elif info.get(SCENE_MANIFEST) == CARPLAY_SCENES:
        del info[SCENE_MANIFEST]
    else:
        return
    with info_path.open("wb") as fh:
        plistlib.dump(info, fh, fmt=plistlib.FMT_XML)


def main(argv):
    command, *args = argv
    if command == "entitlements":
        src, apple_dir, aps_env, communication, app_group, carplay_enabled = args
        entitlements(src, apple_dir, aps_env, communication == "1", app_group == "1", carplay_enabled == "1")
    elif command == "carplay":
        ios_dir, apple_dir, enabled = args
        carplay(ios_dir, apple_dir, enabled == "1")
    elif command == "extension":
        source, apple_dir, build_number, ios_conf, team, enabled, bundle_id, deployment_target = args
        extension(source, apple_dir, build_number, ios_conf, team, enabled == "1", bundle_id, deployment_target)
    else:
        raise SystemExit(f"unknown command {command!r}")


if __name__ == "__main__":
    main(sys.argv[1:])
