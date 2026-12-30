# Android 下拉容器交接验证

独立测试 App 直接编译项目的 `PullActionBridge.kt`，使用真实 Android View 和 SmartRefreshLayout 验证以下场景。

- 已显示的列表挂入下拉容器后，在下一轮父布局前从父容器派发触摸，检查子行能否收到按下事件，并检查父容器内边距及后续尺寸变化。
- 列表初始宽高均为零时，下拉容器跟随父视口从 720 调整到 960 像素，解除后列表不恢复成零高。
- 旧实例卸载不影响新实例，模拟挂载失败后原列表回到原位。

App 使用独立包名，不依赖或覆盖业务 App。它不验证 uni-app 的页面 ID 查找或用户原始白屏。

使用 JDK 17、Android SDK 36 和 Gradle 8.14.3；在本目录运行：

```sh
gradle :app:assembleDebug
adb -s <设备序列号> install -r app/build/outputs/apk/debug/app-debug.apk
adb -s <设备序列号> shell am start -n com.nuwax.qa.pullhandoff/.MainActivity
adb -s <设备序列号> logcat -d -s PullHandoffQA:I
```

日志出现 `PASS` 后检查页面列表可见并可以滚动。测试中注入的 `NuwaxPullAction` 挂载失败警告是预期现象。
