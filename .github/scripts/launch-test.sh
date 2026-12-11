#!/usr/bin/env bash
# Installs the APK on the Android emulator, opens the app and checks it is still running
# 30 seconds later. Prints any crash from the phone's log. Fails if the app does not stay open.
set -u
APK=$(ls dist/*.apk | head -1)
PKG=com.planahead.app
adb wait-for-device
adb shell settings put global window_animation_scale 0
adb logcat -c
echo "Installing $APK"
adb install -r "$APK" || { echo "::error title=Install failed::The APK did not install on the emulator"; exit 1; }
adb shell monkey -p $PKG -c android.intent.category.LAUNCHER 1
sleep 30
PID=$(adb shell pidof $PKG | tr -d '\r')
adb exec-out screencap -p > dist/launch-screen.png || true
adb logcat -d > dist/logcat.txt
echo "----- crash lines -----"
grep -E "FATAL EXCEPTION|AndroidRuntime|ReactNativeJS|Unhandled|Exception|Error:" dist/logcat.txt | grep -v "^.*W/.*deprecated" | head -150
if [ -z "$PID" ]; then
  MSG=$(grep -A3 "FATAL EXCEPTION" dist/logcat.txt | head -4 | tr '\n' ' ' | cut -c1-900)
  echo "::error title=App closed after opening::$MSG"
  exit 1
fi
echo "::notice title=Launch test::The app opened on Android 14 (emulator) and was still running after 30 seconds (pid $PID)."
