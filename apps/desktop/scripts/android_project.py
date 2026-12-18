import pathlib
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


def main(argv):
    command, *args = argv
    if command == "manifest":
        manifest(*args)
    elif command == "overlay":
        overlay(*args)
    else:
        raise SystemExit(f"unknown command: {command}")


if __name__ == "__main__":
    main(sys.argv[1:])
