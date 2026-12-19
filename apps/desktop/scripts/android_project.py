import pathlib
import re
import shutil
import sys
import xml.etree.ElementTree as ET

ANDROID = "http://schemas.android.com/apk/res/android"
TOOLS = "http://schemas.android.com/tools"
CONFIG_CHANGES = (
    "orientation|keyboardHidden|keyboard|navigation|touchscreen|screenSize"
    "|smallestScreenSize|screenLayout|density|fontScale|locale|uiMode"
)
PERMISSIONS = (
    "android.permission.INTERNET",
    "android.permission.ACCESS_NETWORK_STATE",
    "android.permission.RECORD_AUDIO",
    "android.permission.MODIFY_AUDIO_SETTINGS",
)
SCREENS = ("smallScreens", "normalScreens", "largeScreens", "xlargeScreens", "resizeable", "anyDensity")
CAR_SERVICE = ".car.MangoCarAppService"
CAR_APP_SERVICE = "androidx.car.app.CarAppService"
CAR_CATEGORY = "androidx.car.app.category.MESSAGING"
CAR_APPLICATION = "com.google.android.gms.car.application"
CAR_MIN_API = "androidx.car.app.minCarApiLevel"
CAR_MIN_API_LEVEL = "7"
CAR_DEPENDENCIES = (
    "androidx.car.app:app:1.8.0",
    "androidx.car.app:app-projected:1.8.0",
)

ET.register_namespace("android", ANDROID)
ET.register_namespace("tools", TOOLS)


def attr(name):
    return f"{{{ANDROID}}}{name}"


def manifest(path):
    path = pathlib.Path(path)
    tree = ET.parse(path)
    root = tree.getroot()
    application = root.find("application")
    if application is None:
        raise SystemExit(f"no <application> in {path}")
    for permission in PERMISSIONS:
        if not any(node.get(attr("name")) == permission for node in root.findall("uses-permission")):
            root.insert(list(root).index(application), ET.Element("uses-permission", {attr("name"): permission}))
    screens = root.find("supports-screens")
    if screens is None:
        screens = ET.Element("supports-screens")
        root.insert(list(root).index(application), screens)
    for name in SCREENS:
        screens.set(attr(name), "true")
    application.set(attr("resizeableActivity"), "true")
    application.set(attr("enableOnBackInvokedCallback"), "true")
    activity = next(
        (node for node in application.findall("activity") if node.get(attr("name")) == ".MainActivity"),
        None,
    )
    if activity is None:
        raise SystemExit(f"no .MainActivity in {path}")
    activity.set(attr("configChanges"), CONFIG_CHANGES)
    activity.set(attr("windowSoftInputMode"), "adjustResize")
    activity.set(attr("resizeableActivity"), "true")
    ET.indent(tree, space="    ")
    tree.write(path, encoding="utf-8", xml_declaration=True)


def overlay(source, icons, android_dir):
    android_dir = pathlib.Path(android_dir)
    shutil.copytree(source, android_dir, dirs_exist_ok=True)
    shutil.copytree(icons, android_dir / "app" / "src" / "main" / "res", dirs_exist_ok=True)
    manifest(android_dir / "app" / "src" / "main" / "AndroidManifest.xml")


def auto_manifest(path, enabled):
    path = pathlib.Path(path)
    tree = ET.parse(path)
    application = tree.getroot().find("application")
    stale = [node for node in application if node.get(attr("name")) in (CAR_SERVICE, CAR_APPLICATION, CAR_MIN_API)]
    if not stale and not enabled:
        return
    for node in stale:
        application.remove(node)
    if enabled:
        service = ET.SubElement(application, "service", {attr("name"): CAR_SERVICE, attr("exported"): "true"})
        intent = ET.SubElement(service, "intent-filter")
        ET.SubElement(intent, "action", {attr("name"): CAR_APP_SERVICE})
        ET.SubElement(intent, "category", {attr("name"): CAR_CATEGORY})
        ET.SubElement(application, "meta-data", {attr("name"): CAR_APPLICATION, attr("resource"): "@xml/automotive_app_desc"})
        ET.SubElement(application, "meta-data", {attr("name"): CAR_MIN_API, attr("value"): CAR_MIN_API_LEVEL})
    ET.indent(tree, space="    ")
    tree.write(path, encoding="utf-8", xml_declaration=True)


def auto_gradle(path, enabled):
    path = pathlib.Path(path)
    original = path.read_text(encoding="utf-8")
    lines = [line for line in original.splitlines(keepends=True) if not any(f'"{dependency}"' in line for dependency in CAR_DEPENDENCIES)]
    text = "".join(lines)
    if enabled:
        text, added = re.subn(
            r"^dependencies \{[ \t]*\n",
            lambda match: match.group(0) + "".join(f'    implementation("{dependency}")\n' for dependency in CAR_DEPENDENCIES),
            text,
            count=1,
            flags=re.MULTILINE,
        )
        if added != 1:
            raise SystemExit(f"no dependencies block in {path}")
    if text != original:
        path.write_text(text, encoding="utf-8")


def auto(source, android_dir, enabled):
    source = pathlib.Path(source)
    android_dir = pathlib.Path(android_dir)
    for overlay_file in sorted(path for path in source.rglob("*") if path.is_file()):
        target = android_dir / overlay_file.relative_to(source)
        target.unlink(missing_ok=True)
        if enabled:
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(overlay_file, target)
    if not enabled:
        for overlay_dir in sorted((path for path in source.rglob("*") if path.is_dir()), reverse=True):
            target = android_dir / overlay_dir.relative_to(source)
            if target.is_dir() and not any(target.iterdir()):
                target.rmdir()
    app = android_dir / "app"
    auto_manifest(app / "src" / "main" / "AndroidManifest.xml", enabled)
    auto_gradle(app / "build.gradle.kts", enabled)


def main(argv):
    command, *args = argv
    if command == "manifest":
        manifest(*args)
    elif command == "overlay":
        overlay(*args)
    elif command == "auto":
        source, android_dir, enabled = args
        auto(source, android_dir, enabled == "1")
    else:
        raise SystemExit(f"unknown command: {command}")


if __name__ == "__main__":
    main(sys.argv[1:])
