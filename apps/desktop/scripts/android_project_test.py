import pathlib
import shutil
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

import android_project

DESKTOP = pathlib.Path(__file__).resolve().parent.parent
OVERLAY = DESKTOP / "src-tauri" / "android"
ICONS = DESKTOP / "src-tauri" / "icons" / "android"

MANIFEST = """<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <application
        android:icon="@mipmap/ic_launcher"
        android:usesCleartextTraffic="${usesCleartextTraffic}">
        <activity
            android:configChanges="orientation|screenSize"
            android:launchMode="singleTask"
            android:name=".MainActivity"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
"""


def android(name):
    return f"{{{android_project.ANDROID}}}{name}"


class AndroidProjectTest(unittest.TestCase):
    def setUp(self):
        self.android = pathlib.Path(tempfile.mkdtemp(prefix="mango-android-project-"))
        self.manifest = self.android / "app" / "src" / "main" / "AndroidManifest.xml"
        self.manifest.parent.mkdir(parents=True)
        self.manifest.write_text(MANIFEST, encoding="utf-8")

    def tearDown(self):
        shutil.rmtree(self.android, ignore_errors=True)

    def root(self):
        return ET.parse(self.manifest).getroot()

    def activity(self):
        return self.root().find("application/activity")

    def test_activity_survives_rotation_resize_and_keyboards(self):
        android_project.manifest(self.manifest)
        changes = set(self.activity().get(android("configChanges")).split("|"))
        for change in ("orientation", "screenSize", "smallestScreenSize", "screenLayout", "keyboard", "keyboardHidden", "navigation", "density"):
            self.assertIn(change, changes)
        self.assertEqual(self.activity().get(android("windowSoftInputMode")), "adjustResize")
        self.assertEqual(self.activity().get(android("resizeableActivity")), "true")
        self.assertEqual(self.activity().get(android("launchMode")), "singleTask")

    def test_phones_and_tablets_are_supported(self):
        android_project.manifest(self.manifest)
        screens = self.root().find("supports-screens")
        for name in ("smallScreens", "normalScreens", "largeScreens", "xlargeScreens", "resizeable"):
            self.assertEqual(screens.get(android(name)), "true")
        application = self.root().find("application")
        self.assertEqual(application.get(android("resizeableActivity")), "true")
        self.assertEqual(application.get(android("enableOnBackInvokedCallback")), "true")

    def test_network_and_microphone_permissions_are_added_once_and_cleartext_stays_a_placeholder(self):
        android_project.manifest(self.manifest)
        android_project.manifest(self.manifest)
        permissions = [node.get(android("name")) for node in self.root().findall("uses-permission")]
        self.assertEqual(
            permissions,
            [
                "android.permission.INTERNET",
                "android.permission.ACCESS_NETWORK_STATE",
                "android.permission.RECORD_AUDIO",
                "android.permission.MODIFY_AUDIO_SETTINGS",
            ],
        )
        self.assertEqual(self.root().find("application").get(android("usesCleartextTraffic")), "${usesCleartextTraffic}")
        self.assertIn('xmlns:android="http://schemas.android.com/apk/res/android"', self.manifest.read_text(encoding="utf-8"))

    def test_overlay_copies_the_activity_themes_and_icons(self):
        android_project.overlay(OVERLAY, ICONS, self.android)
        main = self.android / "app" / "src" / "main"
        self.assertIn("WindowInsetsCompat", (main / "java" / "app" / "mango" / "android" / "MainActivity.kt").read_text(encoding="utf-8"))
        self.assertIn("@color/mango_window", (main / "res" / "values-night" / "themes.xml").read_text(encoding="utf-8"))
        self.assertIn("#FF000000", (main / "res" / "values-night" / "mango_colors.xml").read_text(encoding="utf-8"))
        self.assertTrue((main / "res" / "mipmap-anydpi-v26" / "ic_launcher.xml").is_file())
        paths = ET.parse(main / "res" / "xml" / "file_paths.xml").getroot()
        self.assertEqual([(node.tag, node.get("path")) for node in paths], [("cache-path", "opened/")])
        self.assertTrue((main / "res" / "mipmap-xxxhdpi" / "ic_launcher_foreground.png").is_file())
        self.assertEqual(self.activity().get(android("windowSoftInputMode")), "adjustResize")


if __name__ == "__main__":
    unittest.main()
