# TouchPill（触摸胶囊）

A lightweight macOS floating capsule utility designed for touchscreen / tablet-style Mac workflows.

一款面向 Mac 触屏/平板形态的轻量级多功能悬浮胶囊工具。

## Features / 核心功能

- **Floating Capsule Bar（悬浮胶囊条）**: Always-on-top non-activating floating pill with 3 size presets (Small / Medium / Large) and status bar menu.
- **Virtual Touchpad（虚拟触摸板）**:
  - Width matches and aligns cleanly with the floating capsule.
  - Smooth cursor control with adjustable sensitivity slider (`0.5×` – `3.0×`) and Accessibility control snapping.
  - Non-blocking async click state machine for low-latency **single click, double click, triple click**, and **two-finger right click**.
  - On-target ring flash feedback for click confirmation and cancellation.
- **Native HID Two-Finger Recognition (`DBTouchPair.bundle`)**:
  - Reads multi-touch digitizer HID reports directly via `IOKit` (`IOHIDManager`), dynamically tracking window move/resize/screen changes.
- **Voice & Productivity Shortcuts（语音与快捷操作）**:
  - Quick voice input trigger, screenshot capture presets, directional/editing shortcut pad, and Keychain-backed quick fill.

## Build from Source / 从源码构建

Requirements: macOS with Xcode Command Line Tools (`osacompile`, `clang`, `codesign`).

```bash
chmod +x scripts/build.sh
./scripts/build.sh
```

The built app will be placed at `build/TouchPill.app`.

To sign with your own code-signing identity (recommended so macOS Accessibility permissions persist across rebuilds):

```bash
TOUCHPILL_SIGN_ID="Your Signing Identity" ./scripts/build.sh
```

## Run Unit Tests for `DBTouchPair`

```bash
clang -Wall -Wextra -DTEST_PAIR -fobjc-arc -O2 -framework AppKit -framework IOKit \
  src/DBTouchPair.m -o /tmp/test_pair && /tmp/test_pair
```

## Permissions / 系统权限

Grant **Accessibility（辅助功能）** permission to `TouchPill` in **System Settings → Privacy & Security → Accessibility** so it can synthesize mouse clicks and keyboard shortcuts.

## License

MIT
