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

## 双层轮盘和键盘（1.0.32）

胶囊外层保留性能数据、麦克风和轮盘键。普通回车位于默认轮盘外圈右侧。轻点轮盘键只收起已展开的工具面板。面板键盘图标、默认轮盘外圈上滑和菜单栏「显示或收起分体键盘」都可切换独立键盘。再次触发时会正常退出分体键盘，下次触发时重新打开。如果点了键盘自身的「收起」，再次触发会直接显示键盘。此操作不依赖胶囊的辅助功能授权。内置版本保留在菜单栏「打开内置键盘」。

从轮盘键直接滑动，短滑选蓝色内圈，长滑选绿色外圈。松开执行，移到轮盘中心或滑出中心 212 点以外取消。按住 0.5 秒再拖动可移动胶囊。贴边时轮盘会自动向内避让。手指落在可见按钮上就选中该按钮，按钮之间的空隙按轮盘实际中心计算方向。

| 方向 | 内圈 | 外圈 |
| --- | --- | --- |
| 上 | 复制 | 分体键盘 |
| 右上 | 重做 | 截屏 |
| 右 | Tab | 回车 |
| 右下 | 换行（Shift + Return） | 退格 |
| 下 | 粘贴 | 空格 |
| 左下 | Esc | 剪切 |
| 左 | 撤销 | 切换输入法 |
| 左上 | 全选 | 查找 |

外圈在原有方向之间增加了八个位置。按顺时针从上偏右开始，依次为触摸板、Control + 回车、向前删除、Control + Q、摇杆、选字、⌘Q 退出、填入密码。退出当前应用需要在红色电源图标上停留半秒再松开。摇杆和选字只显示一个独立圆形摇杆。蓝色移动光标，紫色选字。轻点轮盘键或再次选择同一动作即可收起。

菜单栏的「自定义双层轮盘」支持按位置选择内置动作、组合键、应用或停用。可恢复默认布局。「闲置 10 秒后淡化」默认开启，不透明度降至 42%，触碰后恢复。

轮盘滑到退格或前删后直接松手删除一次，停留 0.38 秒开始连删。连删时按键变红，移开后本次手势结束，松手不会额外删除。单次最多持续 12 秒。

键盘轻点 ⌫ 删除一次，按住约 0.38 秒后每 95 毫秒退格一次。松手、滑出按键或切换应用即停止，单次长按最多持续 12 秒。组合键只触发一次。

内置键盘使用当前输入法。横竖屏均默认分体，两侧各留 8 点边距。按键宽度缩至原来的 80%，高度不变。关闭「内置键盘左右分体」可居中合并。底部 Dock 自动隐藏时按图标大小估算留白，常显时使用系统可用区域。轻点任一空格键输入空格，按住约 0.34 秒后拖动可上下左右移光标。中/英键发送 Control + Space。豆包语音流程保持不变。

轮盘交互参考 [FlickHalo](https://github.com/Gurara-nya/FlickHalo)。通过 AppKit 独立实现。运行以下测试需要图形会话，测试拦截模拟按键，不向外部应用输入。

```bash
cat src/main.js tests/wheel.js | osascript -l JavaScript
```
