import pathlib
import plistlib
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

import ios_project

DESKTOP = pathlib.Path(__file__).resolve().parent.parent
IOS = DESKTOP / "src-tauri" / "ios"
IOS_CONF = DESKTOP / "src-tauri" / "tauri.ios.conf.json"
ENTITLEMENTS = DESKTOP / "src-tauri" / "Mango.ios.entitlements"

PROJECT_YML = """name: mango-desktop
options:
  bundleIdPrefix: app.mango.ios
targets:
  mango-desktop_iOS:
    type: application
    platform: iOS
    sources:
      - path: Sources
    settings:
      base:
        PRODUCT_BUNDLE_IDENTIFIER: app.mango.ios
    dependencies:
      - framework: libapp.a
        embed: false
"""


class IosProjectTest(unittest.TestCase):
    def setUp(self):
        self.apple = pathlib.Path(tempfile.mkdtemp(prefix="mango-ios-project-"))
        (self.apple / "project.yml").write_text(PROJECT_YML, encoding="utf-8")
        self.generated = []

    def tearDown(self):
        shutil.rmtree(self.apple, ignore_errors=True)

    def extension(self, name, enabled, bundle_id, target):
        ios_project.extension(
            IOS / name, self.apple, "42", IOS_CONF, "TEAM123456", enabled, bundle_id, target,
            generate=self.generated.append,
        )

    def project(self):
        return (self.apple / "project.yml").read_text(encoding="utf-8")

    def test_widgets_off_leaves_the_project_untouched(self):
        self.extension("MangoWidgets", False, "app.mango.ios.Widgets", "17.0")
        self.assertEqual(self.project(), PROJECT_YML)
        self.assertEqual(self.generated, [])
        self.assertFalse((self.apple / "MangoWidgets").exists())

    def test_widgets_on_adds_an_embedded_app_group_extension(self):
        self.extension("MangoWidgets", True, "app.mango.ios.Widgets", "17.0")
        text = self.project()
        self.assertIn("  MangoWidgets:\n    type: app-extension\n", text)
        self.assertIn('    deploymentTarget: "17.0"\n', text)
        self.assertIn("        PRODUCT_BUNDLE_IDENTIFIER: app.mango.ios.Widgets\n", text)
        self.assertIn("        CODE_SIGN_ENTITLEMENTS: MangoWidgets/MangoWidgets.entitlements\n", text)
        self.assertIn("        DEVELOPMENT_TEAM: TEAM123456\n", text)
        self.assertIn("    dependencies:\n      - target: MangoWidgets\n      - framework: libapp.a\n", text)
        self.assertEqual(self.generated, [self.apple])
        with (self.apple / "MangoWidgets" / "Info.plist").open("rb") as fh:
            info = plistlib.load(fh)
        self.assertEqual(info["CFBundleVersion"], "42")
        self.assertEqual(info["NSExtension"]["NSExtensionPointIdentifier"], "com.apple.widgetkit-extension")
        with (self.apple / "MangoWidgets" / "MangoWidgets.entitlements").open("rb") as fh:
            self.assertEqual(plistlib.load(fh)[ios_project.APP_GROUPS_KEY], [ios_project.APP_GROUP])

        self.extension("MangoWidgets", True, "app.mango.ios.Widgets", "17.0")
        self.assertEqual(self.project(), text)
        self.assertEqual(len(self.generated), 1)

        self.extension("MangoWidgets", False, "app.mango.ios.Widgets", "17.0")
        self.assertEqual(self.project(), PROJECT_YML)
        self.assertFalse((self.apple / "MangoWidgets").exists())
        self.assertEqual(len(self.generated), 2)

    def test_both_extensions_embed_side_by_side(self):
        self.extension("MangoNotificationService", True, "app.mango.ios.NotificationService", "15.0")
        self.extension("MangoWidgets", True, "app.mango.ios.Widgets", "17.0")
        text = self.project()
        self.assertIn("      - target: MangoWidgets\n", text)
        self.assertIn("      - target: MangoNotificationService\n", text)
        notification = text.split("  MangoNotificationService:\n", 1)[1].split("\n  mango-desktop_iOS", 1)[0]
        self.assertNotIn("CODE_SIGN_ENTITLEMENTS", notification)
        self.assertIn('deploymentTarget: "15.0"', notification)

    def entitlements(self, app_group, carplay=False):
        ios_project.entitlements(ENTITLEMENTS, self.apple, "production", False, app_group, carplay)
        with (self.apple / "mango-desktop_iOS" / "Mango.ios.entitlements").open("rb") as fh:
            return plistlib.load(fh)

    def test_app_group_entitlement_follows_the_widgets_flag(self):
        default = self.apple / "mango-desktop_iOS" / "mango-desktop_iOS.entitlements"
        default.parent.mkdir(parents=True)
        with default.open("wb") as fh:
            plistlib.dump({"keep": True}, fh)

        values = self.entitlements(True)
        self.assertEqual(values[ios_project.APP_GROUPS_KEY], [ios_project.APP_GROUP])
        self.assertEqual(values["aps-environment"], "production")
        self.assertIn("CODE_SIGN_ENTITLEMENTS: mango-desktop_iOS/Mango.ios.entitlements", self.project())
        with default.open("rb") as fh:
            self.assertEqual(plistlib.load(fh)[ios_project.APP_GROUPS_KEY], [ios_project.APP_GROUP])

        values = self.entitlements(False)
        self.assertNotIn(ios_project.APP_GROUPS_KEY, values)
        with default.open("rb") as fh:
            existing = plistlib.load(fh)
        self.assertNotIn(ios_project.APP_GROUPS_KEY, existing)
        self.assertTrue(existing["keep"])

    def carplay(self, enabled):
        ios_project.carplay(IOS, self.apple, enabled, generate=self.generated.append)

    def info(self):
        with (self.apple / ios_project.INFO_REL).open("rb") as fh:
            return plistlib.load(fh)

    def write_info(self, values):
        path = self.apple / ios_project.INFO_REL
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("wb") as fh:
            plistlib.dump(values, fh)

    def test_carplay_off_leaves_the_project_info_and_entitlements_untouched(self):
        self.write_info({"CFBundleDisplayName": "Mango"})
        self.carplay(False)
        self.assertEqual(self.project(), PROJECT_YML)
        self.assertEqual(self.generated, [])
        self.assertEqual(self.info(), {"CFBundleDisplayName": "Mango"})
        self.assertFalse((self.apple / ios_project.CARPLAY_TARGET).exists())
        self.assertNotIn(ios_project.CARPLAY_KEY, self.entitlements(False))

    def test_carplay_on_adds_the_scene_sources_and_entitlement_and_off_removes_them(self):
        self.write_info({"CFBundleDisplayName": "Mango"})
        self.carplay(True)
        text = self.project()
        self.assertIn("    sources:\n      - path: MangoCarPlay\n      - path: Sources\n", text)
        self.assertEqual(self.generated, [self.apple])
        sources = sorted(path.name for path in (self.apple / ios_project.CARPLAY_TARGET).iterdir())
        self.assertEqual(sources, ["AgentAvatarRenderer.swift", "MangoCarModels.swift", "MangoCarPlaySceneDelegate.swift"])
        scenes = self.info()[ios_project.SCENE_MANIFEST]["UISceneConfigurations"]
        car = scenes[ios_project.CARPLAY_ROLE][0]
        self.assertEqual(car["UISceneClassName"], "CPTemplateApplicationScene")
        self.assertEqual(car["UISceneDelegateClassName"], "MangoCarPlaySceneDelegate")
        self.assertEqual(scenes["UIWindowSceneSessionRoleApplication"][0]["UISceneDelegateClassName"], "TaoSceneDelegate")
        self.assertIn("class MangoCarPlaySceneDelegate", (self.apple / "MangoCarPlay" / "MangoCarPlaySceneDelegate.swift").read_text(encoding="utf-8"))

        self.assertIs(self.info()[ios_project.SCENE_MANIFEST]["UIApplicationSupportsMultipleScenes"], True)

        self.carplay(True)
        self.assertEqual(self.project(), text)
        self.assertEqual(len(self.generated), 2)

        self.carplay(False)
        self.assertEqual(self.project(), PROJECT_YML)
        self.assertEqual(self.info(), {"CFBundleDisplayName": "Mango"})
        self.assertFalse((self.apple / ios_project.CARPLAY_TARGET).exists())
        self.assertEqual(len(self.generated), 3)

    def test_carplay_off_keeps_a_scene_manifest_it_did_not_write(self):
        other = {ios_project.SCENE_MANIFEST: {"UIApplicationSupportsMultipleScenes": False}}
        self.write_info(other)
        self.carplay(False)
        self.assertEqual(self.info(), other)

    def test_carplay_entitlement_follows_the_flag(self):
        default = self.apple / "mango-desktop_iOS" / "mango-desktop_iOS.entitlements"
        default.parent.mkdir(parents=True)
        with default.open("wb") as fh:
            plistlib.dump({"keep": True}, fh)
        self.assertIs(self.entitlements(False, carplay=True)[ios_project.CARPLAY_KEY], True)
        with default.open("rb") as fh:
            self.assertIs(plistlib.load(fh)[ios_project.CARPLAY_KEY], True)
        self.assertNotIn(ios_project.CARPLAY_KEY, self.entitlements(False))
        with default.open("rb") as fh:
            self.assertNotIn(ios_project.CARPLAY_KEY, plistlib.load(fh))

    def test_carplay_needs_the_generated_info_plist(self):
        with self.assertRaises(SystemExit):
            self.carplay(True)


if __name__ == "__main__":
    unittest.main()
