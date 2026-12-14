#!/usr/bin/env python3
"""Patch the freshly generated Capacitor iOS project (run from the repo root after `npx cap add ios`)."""
import plistlib, re, sys
from pathlib import Path

APP = Path("ios/App/App")
def fail(msg):
    print("ERROR:", msg); sys.exit(1)

# 1. Info.plist: microphone text + background audio
plist_path = APP / "Info.plist"
if not plist_path.exists(): fail(f"{plist_path} not found")
with open(plist_path, "rb") as f: plist = plistlib.load(f)
plist["NSMicrophoneUsageDescription"] = "Socialka needs the microphone for voice calls with your friends."
plist["NSCameraUsageDescription"] = "Socialka uses the camera only when you choose to show yourself to the people in your room."
modes = list(plist.get("UIBackgroundModes", []))
if "audio" not in modes: modes.append("audio")
plist["UIBackgroundModes"] = modes
# Optional Google sign-in: URL scheme from ios-native/GoogleService-Info.plist (REVERSED_CLIENT_ID)
gsi = Path("ios-native/GoogleService-Info.plist")
if gsi.exists():
    with open(gsi, "rb") as f: reversed_id = plistlib.load(f).get("REVERSED_CLIENT_ID")
    if not reversed_id: fail("GoogleService-Info.plist has no REVERSED_CLIENT_ID (enable Google sign-in in Firebase, then download it again)")
    types = list(plist.get("CFBundleURLTypes", []))
    if not any(reversed_id in t.get("CFBundleURLSchemes", []) for t in types):
        types.append({"CFBundleURLSchemes": [reversed_id]})
    plist["CFBundleURLTypes"] = types
    print("Google URL scheme added")
with open(plist_path, "wb") as f: plistlib.dump(plist, f)
print("Info.plist patched")

# 2. Make the app create our MainViewController (so the native plugin gets registered)
#    Capacitor 9: no storyboard, CapacitorView.swift returns CAPBridgeViewController().
#    Older Capacitor: Main.storyboard names CAPBridgeViewController.
done = False
for cv in Path("ios/App").rglob("CapacitorView.swift"):
    src = cv.read_text(encoding="utf-8")
    if "MainViewController" in src:
        done = True
    elif "CAPBridgeViewController()" in src:
        cv.write_text(src.replace("CAPBridgeViewController()", "MainViewController()"), encoding="utf-8")
        print(f"{cv} patched"); done = True
for sb_path in Path("ios/App").rglob("Main.storyboard"):
    sb = sb_path.read_text(encoding="utf-8")
    new_sb, n = re.subn(r'customClass="CAPBridgeViewController"\s+customModule="Capacitor"(\s+customModuleProvider="target")?',
                        'customClass="MainViewController" customModule="App" customModuleProvider="target"', sb)
    if n:
        sb_path.write_text(new_sb, encoding="utf-8"); print(f"{sb_path} patched"); done = True
if not done:
    print("Project files:")
    for p in sorted(Path("ios/App/App").rglob("*")):
        if p.is_file(): print(" ", p)
    fail("could not find where CAPBridgeViewController is created (no CapacitorView.swift / Main.storyboard)")

# 3. Swift: append plugin + view controller to AppDelegate.swift (already part of the target)
ad_path = APP / "AppDelegate.swift"
if not ad_path.exists(): fail(f"{ad_path} not found")
ad = ad_path.read_text(encoding="utf-8")
if "CallServicePlugin" not in ad:
    ad += "\n" + Path("ios-native/CallServicePlugin.swift").read_text(encoding="utf-8")
    ad_path.write_text(ad, encoding="utf-8")
print("AppDelegate.swift patched")
