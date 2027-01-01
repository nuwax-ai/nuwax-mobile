# 划掉任务后推送断连的技术方案：STICKY 锚点服务（Android，仅非厂商通道设备）

面向：nuwax-mobile 端上开发。
前置阅读：[im-offline-push.md](im-offline-push.md)（现有 uni-push 2.0 链路）、
[im-push-fallback-plan.md](im-push-fallback-plan.md)（2026-11-04 的 FGS + WebSocket 兜底计划，本文是其**简化替代方案**）。

状态：**主线已移除保活与开机自启（2026-12-31，华为应用市场「保活 / 自启动 / 后台拉活」审核要求）**：
`PushKeepAliveService`（START_STICKY）、`PushReviveJobService` / `PushReviveScheduler`（JobScheduler）、
`PushBootstrap` / `PushBootstrapProvider`（ContentProvider 自启动）及根清单 `RECEIVE_BOOT_COMPLETED` 已删除；
`nuwax-push-keepalive` 模块只保留 DCloud 回调桥、headless 普通通知与会话闸门（`com.nuwax.pushbridge`），
不再拉起进程或服务。因此从最近任务划掉 App 后，无厂商通道设备不再自动恢复离线推送，需重新打开 App。
本文件以下内容为移除前的历史方案与真机证据，保留备查。

历史状态：**三星 One UI 真机已验证普通 IM 通知链路可用**（2026-11-25）：用户从最近任务划掉 App 后，
PC 端发送真实消息，手机仍能在下拉通知面板收到系统通知。随后补齐了 headless 场景的桌面数字角标，
角标继续使用服务端下发的未读总数，App 打开后的既有清零／校准逻辑保持不变。系统「强行停止」及
三星 MARs autorun 未授权导致的 force-stop 仍不在本方案可恢复范围内。

第 1–3 节保留早期设备调查记录，不作为当前版本端到端送达证明；当前实现以第 4 节为准。

---

## 0. 一句话目标

让「**没有厂商推送通道**」的 Android 设备（首要目标：国行三星），在用户从最近任务划掉 App 之后，
仍能通过 **个推自建通道** 收到离线推送 —— 做法是新增一个 `START_STICKY` 锚点服务，
被系统杀掉后由 AMS 自动拉活，进程回来后让个推自己重连长连接。

不引入第二套推送通道，不改厂商通道设备的行为，不挂常驻通知。

---

## 1. 背景

### 1.1 现状

- 端上推送走 uni-push 2.0（底层个推 SDK 3.3.7.0）。
- 国内发版只配置了 **华为 / 荣耀 / 小米 / OPPO / vivo** 五家厂商通道（`manifest.json` 的 `app-android.distribute.modules.uni-push`）。
- **FCM 未配置**（`utils/push/pushBackgroundStatus.uts` 的 `fcmConfigured = false`）。
- 因此 `vendor == "none"` 的设备（典型：国行三星）只能走个推**自建通道**——`com.nuwax.app:pushservice` 进程里维持一条 TCP 长连接。

### 1.2 问题

用户从最近任务向上划掉 App 后，`:pushservice` 进程连同主进程一起被系统杀掉，长连接断开。
由于该进程不能再自动恢复，**此后所有离线推送都收不到，直到用户手动重新打开 App**。

### 1.3 已有的相关能力

| 能力 | 位置 | 说明 |
|---|---|---|
| 厂商判定 | `utils/push/pushBackgroundStatus.uts` `readVendor()` | 返回 `huawei/honor/xiaomi/oppo/vivo/fcm/none/unknown` |
| 手动设置引导弹窗 | `utils/push/pushBackgroundGuide.uts` | 首次登录后 6.5s，`vendor == "none"` 且需要设置时弹 |
| 「我的」页状态入口 | `subpackages/pages/settings/settings.uvue` | 展示并跳转电池优化设置 |

---

## 2. 调研结果（真机 + 反编译实证）

测试设备：Samsung One UI，`com.nuwax.app`，Android 14 类 ROM（软件版本号见 `Build.VERSION`）。
所有结论均来自**设备实测日志**与**设备自带 `services.jar` / APK 反编译**，非 AOSP 通用常识推断。

### 2.1 现象：划掉后整包进程被杀

```
15:12:01.220 I/ActivityManager: Killing <pid>:com.nuwax.app:pushservice/u0a16 (adj 500): remove task
15:12:01.220 I/ActivityManager: Killing <pid>:com.nuwax.app/u0a16          (adj 100): remove task
```

`reason` 恒为 `remove task`，无 OOM / LMKD / crash / ANR。划掉后 `ps -A | grep nuwax` 与
`dumpsys activity services com.nuwax.app` 均为空。

### 2.2 根因一：三星按「包名」而不是「task 内进程」收集待杀进程

反编译设备 `services.jar`（`classes3.dex`），三星定制了
`com.android.server.wm.ActivityTaskSupervisor.killTaskProcessesIfPossible(Task)`：

```
0003: task.getBasePackageName()                 → "com.nuwax.app"
0009: mService.mProcessNames.getMap()           → 遍历全系统进程表
002e: if (app.mUserId != task.mUserId) continue
0035: if (app == mService.mHomeProcess) continue
0038: app.containsPackage(basePackageName)      → ★ 只要进程"包含这个包"就通过
003f: app.shouldKillProcessForRemovedTask(task)
0046: app.hasForegroundServices() && isAutoRunBlockedApp() → 两者都真才放弃
0064: list.add(app)
```

随后 `ActivityManagerService$LocalService.killProcessesForRemovedTask(list)` 对列表内每个
`ProcessRecord` 调 `killLocked("remove task", ...)`。

原始 AOSP 只收集 task 内 activity 所属进程；三星把范围扩大到**所有同包名进程**，
所以 `:pushservice`（不属于该 task）也被一起算进来。

日志中还有三星自己的埋点可佐证这条链路是「用户手势移除」策略：

```
D/ActivityManager: [SD] user menu kill listen remove action name:com.nuwax.app uid:10016
```

### 2.3 根因二：这条链路不认任何省电状态

`shouldKillProcessForRemovedTask` 的实现（`WindowProcessController`）只遍历 activities：

```
for each activity:
    if (!r.mAppStopped) return false
    if (taskId != removedTask.mTaskId && task.inRecents) return false
return true
```

**完全不看前台服务、电池优化、Doze 白名单、待机桶。**

实测验证：把 App 加入电池优化「不受限制」后（`dumpsys deviceidle whitelist` = `user,com.nuwax.app,10016`，
`am get-standby-bucket` = `5` = `EXEMPTED`），划掉仍然被杀，日志与之前逐字相同。

### 2.4 根因三：个推的 Service 是 `START_NOT_STICKY`，不会被系统重启

APK 反编译（`classes3.dex`）：

- `uts.sdk.modules.DCloudUniPush.UniPushService` 是**空壳子类**，`extends com.igexin.sdk.PushService`，
  只有 `<init>()V`，**没有任何方法 override**。
- `com.igexin.sdk.PushService.onStartCommand` 完整字节码（12 code units）：

  ```
  0000: invoke-super {v1,v2,v3,v4}, Landroid/app/Service;.onStartCommand:(Intent;II)I
  0003: ServiceManager.getInstance()
  0007: invoke-virtual ServiceManager.a:(Service;Intent;II)I    ← 返回值被丢弃
  000a: const/4 v2, #int 2                                      ← START_NOT_STICKY
  000b: return v2
  ```

- `com.igexin.sdk.GTIntentService.onStartCommand` 同样 `const/4 v1, #int 2` 后 `return`。
- 全 dex 检索：`onTaskRemoved` 命中 **0** 次，`startForeground` 命中 **0** 次。

Manifest（官方 `uni-push-release.aar` 内与打包后 APK 一致）：

```xml
<service
    android:name="uts.sdk.modules.DCloudUniPush.UniPushService"
    android:exported="true"
    android:label="PushService"
    android:process=":pushservice" />
```

无 `android:stopWithTask`、无 `android:persistent`、无 `android:foregroundServiceType`。

划掉后的实际日志：

```
W/ActivityManager: Scheduling restart of crashed service ...UniPushIntentService in 1000ms for connection
```

只有 `for connection`（bind 重连），**没有 `for start-requested`，也没有后续的 `Start proc`**
——因为 bind 它的客户端（`:pushservice`）也在同一毫秒死了，重连调度到点后无事可做。

### 2.5 对照实验：钉钉为什么能活

同一台设备、同样的划掉动作，钉钉（`com.alibaba.android.rimet`）：

```
15:12:01.220 Killing 14499 :gpu_process          (adj 0): remove task
15:12:01.220 Killing 13989 :normal_render_proc0  (adj 0): remove task
15:12:01.220 Killing 10847 主进程                 (adj 0): remove task
15:12:01.222 Killing 11378 :channel              (adj 100): remove task
        ↑ 被杀得和女娲一样干净

15:12:01.342 Scheduling restart LWPService in 1000ms for start-requested
15:12:02.361 Start proc 18020 com.alibaba.android.rimet for service {LWPService}
        ↑ 1.38 秒后整个进程被拉回来了（PID 全换新）
```

关键差异（`dumpsys activity services` 的 `stopIfKilled` 字段）：

| | 女娲 | 钉钉 |
|---|---|---|
| 长连接服务 | `UniPushService` | `LWPService` |
| `onStartCommand` 返回 | **2**（NOT_STICKY） | **1**（STICKY，`stopIfKilled=false`） |
| 重启调度 | `for connection` | `for start-requested` |
| 结果 | 进程消失 | 1.38s 后拉活 |

**结论：两台设备被杀的方式完全相同，差别只在 `onStartCommand` 的返回值。**

钉钉同时有 13 个服务、0 个前台服务，也没有用常驻通知 —— 说明「前台服务」不是这个问题的必需项。

### 2.6 ★更上游的闸门：三星 autorun（自动运行）权限

这一条是 2026-11-24 真机实测才发现的，比 `START_STICKY` 更关键。

**现象**：同一个 App、同一个划掉动作，reason 会出现两种完全不同的结果。

| 时间 | uid | reason | 结果 |
|---|---|---|---|
| 14:29 / 14:57 | `u0a16`（旧安装） | `remove task` | 普通 kill，STICKY 能救 |
| 16:32 / 16:35 | `u0a509`（重装后） | `stop com.nuwax.app due to MARs #2` | **force-stop，STICKY 无效** |
| 16:38（在系统设置里重新授权自动运行后） | `u0a509` | `remove task` | 恢复正常，STICKY 生效 |

**`MARs #2` 的真实身份**：三星 `MARsPolicyManager` 的 **autorun 策略**。

```
V/MARsPolicyManager: Recent_Kill: add mRestrictedPackages com.nuwax.app policy --autorun(2)
```

反编译 `services.jar`（`classes.dex`）确认调用链：

```
MARsPolicyManager.forceRunPolicyForRecentKill(int policy, String pkg)
  └─ forceKillPackage(pkg, Policy(autorun), uid, userId)
       └─ ActivityManagerService.forceStopPackage(pkg, userId)     ← 强制停止
```

`forceStopPackage` 会**清空所有服务的重启队列**，因此：

- 日志里**一条 `Scheduling restart` 都不会有**；
- 进程被杀后**不会**因 `START_STICKY` 恢复；
- App 进入 stopped 状态，**连开机广播都收不到**，直到用户手动打开。

**触发条件**：三星的"自动运行"授权是跟着 **uid + 包名** 记的。
重装 App（换签名/换安装来源）会导致 uid 变化 → 之前的授权失效 → 被当作"未授权应用" → 划掉直接强停。

> ★这与 Android 标准的 `battery_optimization`（`dumpsys deviceidle whitelist`）是**两套独立机制**。
> 只把 App 加进 Doze 白名单并设为「不限制」**不能**解除此限制（实测验证过）。

**部署要求（必须写进安装引导）**：非厂商通道设备必须在三星设置里显式授权自动运行，两个入口任选：

```
设置 → 电池和设备维护 → 电池 → 后台使用限制
  → 把「女娲伙伴」放进「从不休眠的应用」

或

设置 → 应用程序 → 女娲伙伴 → 电池 → 选「不受限制」/ 打开「允许后台活动」
```

授权后实测恢复为 `remove task`，STICKY 在 **1.04 秒**后拉活进程：

```
16:38:14.940 Killing <pid>:com.nuwax.app (adj 100): remove task
16:38:14.965 Scheduling restart of crashed service ...PushKeepAliveService in 1000ms for start-requested
16:38:15.979 Start proc <newpid>:com.nuwax.app:pushservice for service {...PushKeepAliveService}
16:38:16.618 NuwaxPushKeepAlive: onCreate: start Getui PushService ok
16:38:16.682 Start proc <pid>:com.nuwax.app for content provider {com.getui.gtc.base.GtcProvider}
```

> 注意：拉活后 AMS 同时给 `UniPushService` 也发了一条 `for start-requested` 调度
> （`in 10999ms` 错峰），说明同进程被拉活后 AMS 会把它一并纳管 —— 这是额外收益。

---

## 3. 产品闸门（重要）

### 3.1 只在「没有厂商通道」的设备启用

判定口径与现有 `readVendor()`（`utils/push/pushBackgroundStatus.uts`）完全一致，
即 `vendor == "none"`。

实现上不能直接调 `getPushBackgroundStatus()`：`pushBackgroundStatus.uts` 反向 import 了
`imPushClient.uts`（`getImNotifyPermissionState`），在 `imPushClient` 里引用会形成循环依赖。
因此接入点改为调用纯策略层的 `classifyOemPushVendor()`（`utils/push/pushBackgroundPolicy.uts`，
无任何项目内依赖）。

**两者等价**：`pushBackgroundStatus` 里 `fcmConfigured` 恒为 `false`，因此 `fcmForVendor`
恒为 `"unavailable"`，`resolvePushSystemVendor` 在 OEM 未命中时必然返回 `"none"`。
即「OEM 未命中 ⟺ vendor == none」。

> ★若将来接入 FCM 并把 `fcmConfigured` 改为 `true`，接入点必须同步改成走 `readVendor` 口径，
> 否则装了 GMS 但 OEM 未命中的设备会被误判。

| vendor | 行为 |
|---|---|
| `huawei` / `honor` / `xiaomi` / `oppo` / `vivo` / `fcm` | **不启动**锚点服务，离线推送继续走厂商通道，行为完全不变 |
| `none` | 启动锚点服务 |
| `unknown` | **不启动**（fail-safe，与现有 `vendorPushAvailable = vendor != "none"` 口径一致） |

### 3.2 闸门必须用 `vendor`，不能用「是否弹过窗」

现有弹窗的触发条件是：

```ts
if (status.vendor != "none" || !status.manualSettingsRequired) return;
```

`manualSettingsRequired` 是**状态**：用户按引导把电池优化设好后它变成 `false`，弹窗不再出现。
但设备仍然是 `vendor == "none"`，划掉照样被杀。

> **因此闸门条件 = `vendor == "none"`（设备属性，恒定），而不是「该用户见过弹窗」。**

反过来也存在：用户点了「稍后」（30 天冷却）从没设置过，`manualSettingsRequired` 仍为 `true`
但没弹窗 —— 这类用户同样是目标人群。

### 3.3 与现有电池引导的关系

**保留现有弹窗，两者是互补关系，不是替代：**

- 电池优化白名单解决的是 **Doze / 后台限制 / 待机桶** 导致的「不划掉也被冻结」；
- 锚点服务解决的是 **划掉后被 kill** 这一个特定场景。

---

## 4. 当前实现与验收

### 4.1 完整链路

```text
登录后 users/me 确认账号 + 当前推送偏好
  → 保存原生闸门（用户 ID、环境、开关；无 token）
  → 非厂商设备启动主进程 PushKeepAliveService
  → 系统允许时通过 START_STICKY 重建服务
  → 官方 initialize + startService 请求连接
  → PushRuntime 在 PushActionHolder 外安装无 Activity 回调桥
  → SDK online / CID / transmission 独立回调
  → 来电保持原生 VoIP 分流
  → 普通消息：有 Activity 交给原 UTS；无 Activity 由 ImHeadlessPush 补通知
  → 复用 SDK 通知渠道、payload、点击 Intent 和 click 事件
  → 读取同一 payload.badge，通过 DCloud BadgeHelper 更新 Launcher 数字角标
  → App 打开／回前台后仍由既有 unread-total 链路清零或校准角标
```

主进程存在、初始化返回、缓存 CID 存在都不是在线或通知送达证明。STICKY 没有固定一秒重启、后台常驻或强制停止后恢复的保证。

### 4.2 修正的断点

- `PushKeepAliveService.kt` 去掉进程级永久 initialized 标记。已受理请求限流 10 秒，明确异常最多重试 3 次，下次前台请求可再次尝试。SDK 内部吞错仍只能由在线/收包回调识别，不使用私有 PushCore 入口。
- `index.uts` 启动返回是否受理；没有 Activity 或发生异常返回 false，外层不再永久标记成功。
- `PushRuntime.kt` 保留 DCloud 的 `UniPushIntentService`，通过公开的 `PushActionHolder.setPushAction` 包装标准 `UserPushAction`。普通消息先做 VoIP/无 Activity 分流，未处理时完整转发 DCloud 原回调；不依赖有 Activity 的 initPush，也不修改组件启用状态。
- `ImHeadlessPush.kt` 只补非厂商设备普通透传，直接复用 SDK 的 PushMessage/createNotification，不等待业务 receive 回调、不全局修改 force_notification。已处理消息不再进入父类排队，避免重复展示。
- 划掉 App 后 uni-app 运行时可能尚未初始化 `currentApp`，直接调用 `UTSAndroid.getUniActivity()` 会抛 `UninitializedPropertyAccessException`。当前实现用安全探测把该状态识别为「无 Activity」，避免原生收包后在创建通知前崩溃。
- headless 通知不会执行 JS/UTS 的 `setAppBadgeNumber`。当前实现从与现有角标同源的 `payload.badge` 读取服务端未读总数，通过基座内置 `BadgeHelper.sendBadgeNumber` 写入 Launcher；角标失败只记录警告，不重复创建通知，也不影响通知本身。
- 原生闸门由 imPushPreference.uts 在身份确认及偏好变化时同步；imSessionScope.uts 在退出、切账号或会话失效时先关闭原生展示并停止锚点服务。
- 原生通知检查通知权限和载荷环境；去重仅保存用户/环境/消息定位的哈希与时间，最多 128 条、24 小时。普通推送仍依赖服务端 CID/设备绑定路由，没有收件人字段的载荷不作为原生接收者鉴权证明。

来电/会议原生邀请先走原有 VoIP 校验，不降级成普通聊天通知。有 Activity 的展示和厂商通道保持原路径。

### 4.3 打包边界

本次包含 Kotlin 服务、接收桥和 Android Manifest 声明，**不能仅热更 uvue/uts 验证**。旧云基座里没有
这些原生类时，即使业务资源编译成功也不会凭空生成接收器。必须重新云打 Android 自定义基座；本地路线
则须重新生成 App 资源并重打 Android 自定义基座。新基座确认已包含原生类和 Service 后，普通 uvue/uts
业务改动才可继续复用该基座运行。

云打包从 `uni_modules/nuwax-push-keepalive/utssdk/app-android/src` 直接编译 `PushRuntime.kt` 与 `ImHeadlessPush.kt`。项目和插件 manifest 都不再移除、替换或禁用 DCloud 默认接收器；`configure_unipush.py` 的本地基座路线同样保留 SDK 原组件。标准基座或旧包不具备原生兜底。

桥接接口按本机 HBuilderX 5.34 / gtsdk 3.3.7.0 AAR 核对；升级 SDK 后需重新核对接口及点击行为。

#### 依赖声明与编译期（2026-12-04）

插件**不在** `utssdk/app-android/config.json` 里声明 `com.getui:gtsdk`，Kotlin 侧也不 `import com.igexin.*`。

原因是 HBuilderX 编译 uts 插件的依赖解析只接受裸坐标：`out/index.js` 的
`addPrefix = (t, e = "implementation") => t.includes(e) ? t : `${e} '${t}'``。任何
`compileOnly(...) { exclude ... }` 或 `implementation(...) { transitive = false }` 这样的闭包写法，
要么被包成非法 Gradle 行，要么在 `dependenciesFilePath` 的 `split(" ")[1]` 里只取到 `{`，
依赖都进不了编译类路径，报 `error18 找不到名称 igexin / PushManager`。两种写法此前都试过，均无效。

现在的做法：`PushBootstrap` 用反射调用
`com.igexin.sdk.PushManager.getInstance().initialize(Context)`（签名见 gtsdk 3.3.7.0 AAR，
`public static PushManager getInstance()` / `public void initialize(android.content.Context)`），
与同插件 `ImHeadlessPush` 一致 —— 编译期零依赖，运行时从基座 uni-push 模块取类。
`make base-android` 因此也不会把 gtsdk 二次打进基座，不会与 uni-push 自带的 `com.getui:gtc-dcloud` 重复类。

升级 gtsdk 或 DCloud 的 uni-push 模块后，需重新核对上述两个方法签名；若 `initialize` 被改成
`initialize(Context, PushEventListener)`，反射会静默失败，只能从 `Log.w("NuwaxPush", "getui init failed")` 看出。

改动 `config.json` 后若 HBuilderX 仍报旧错误，清一次 uts 编译缓存
（`unpackage/cache/uts_custom_android` 下对应模块目录，或 `--cleanCache true`）。

### 4.4 2026-11-25 三星真机结论

| 验证项 | 结果 | 说明 |
|---|---|---|
| 新云基座包含新增原生实现 | 通过 | Kotlin 接收桥、STICKY Service 与 Manifest 声明进入 APK；旧基座不能验证本方案 |
| App 前台普通消息 | 通过 | 沿用现有 UniPush/UTS/WebSocket 逻辑，没有改为 headless 展示 |
| 从最近任务划掉后普通消息 | **通过** | PC 端发送真实消息后，三星下拉通知面板出现系统通知 |
| 连续消息通知 | 通过 | 划掉后可继续收到实时通知，不只首条有效 |
| headless 通知崩溃 | 已修复 | 未初始化 `currentApp` 时安全判定为无 Activity，再创建通知 |
| 桌面数字角标 | 已修复实现 | 从服务端 `payload.badge` 写入 DCloud BadgeHelper，不再固定为 1 |
| 打开 App 后角标清零／校准 | 保持原逻辑 | 继续由现有 unread-total 与 `setAppBadgeNumber` 链路处理，没有被原生兜底覆盖 |
| 系统强行停止／MARs force-stop | 不支持恢复 | Android stopped 状态会清除 Service 重启调度，必须由用户重新打开 App |

本次成功的关键不是单独「拉起个推 Service」，而是四段必须同时成立：

1. 非厂商设备启用可由 AMS 重建的 `START_STICKY` 主进程锚点；
2. 重建后重新安装 DCloud 回调桥并调用官方 `PushManager.initialize`／`UniPushService`；
3. 在没有 Activity/UTS 运行时的进程内，原生完成普通消息通知、点击数据登记、去重和角标；
4. 用户登录、推送偏好、环境和退出状态同步到最小原生会话闸门，避免错账号或关闭推送后仍展示。

### 4.5 对原功能的影响边界

- **不修改 WebSocket 协议、重连或消息处理**；App 活跃时仍由原有 WebSocket/UTS 链路刷新页面。
- **不替换 UniPush／个推 SDK**；只包装 DCloud 已有回调，未处理的回调完整转发原实现。
- **厂商通道设备不启动锚点服务**；华为、荣耀、小米、OPPO、vivo 等继续走原厂商离线通道。
- **有 Activity 时不创建第二条通知**；headless 处理返回 false，交还原 UTS 逻辑，避免重复通知。
- **VoIP／会议载荷不降级成聊天通知**；继续交给原生通话校验和分流。
- 登录失效、切账号、切环境、退出或用户关闭消息推送时，先关闭原生会话并停止锚点服务。
- 回调桥或角标增强失败时保留 DCloud 原流程；异常只留 `Log.w`，不因增强失败阻断登录、WebSocket 或原推送初始化。

### 4.6 日志与静态回归

验收阶段使用过的 `connection requested`、`sdk online`、`native transmission received`、
`notification submitted`、`badge submitted` 等状态日志已删除，避免生产环境持续输出。当前仅保留桥接、连接、
通知和角标失败的警告日志；正常链路以系统通知、角标、ActivityManager Service 状态和真实消息结果验收。

无需平台编译的回归：

```bash
node --test scripts/im-push-keepalive.test.mjs scripts/im-push-cid.test.mjs
pnpm exec vitest run tests/im/pushPreference.test.ts tests/im/pushBindingSwitch.test.ts tests/voip/unipushBuild.test.ts tests/voip/pushSend.test.ts
git diff --check
```

重打基座后分别验：普通划掉、系统强制停止、锁屏短时/长时、断网恢复；同时检查前台不重复、退出/关闭推送不展示、来电分流、通知点击跳转、角标连续递增及打开 App 后清零。记录包版本和消息标识，不能只凭进程重启判定通过。

### 4.7 JobScheduler 兜底（2026-12-03 新增）

**问题**：AMS 的服务重启延迟会随「同一服务短时间内被杀」的次数递增。三星 SM-G9910 实测
`Scheduling restart of crashed service ... in ...ms` 按 **4 倍** 递增：

```
1000 → 4000 → 16000 → 64000 → 256000 → 1024000 → 4096000ms（≈68 分钟）
```

期间进程不在、离线推送与会议邀请全部收不到。触发条件只是「几分钟内连续划掉 5–7 次」，
测试机很容易打出来；这不是 AMS 的 60s 上限，也不是我们能配置的参数。

**兜底实现**（`PushReviveScheduler.kt` / `PushReviveJobService.kt` / `PushBootstrap.kt`）：

| 时机 | 行为 |
|---|---|
| 服务以 headless 方式被拉起（划掉后） | 排 60s 后的 one-shot Job |
| Job 执行完，App 仍不在前台 | 10 分钟后再排一次（心跳） |
| App 回前台（`App.uvue onShow`）或登录流程前台启动锚点 | `cancel()`，前台零唤醒 |
| 登出 / 关闭推送 / 切环境 | `clearNativePushSession` → `stopPushKeepAlive` → `cancel()` |

- Job 执行期间系统给本 uid 临时放行，可以在 Job 内再次 `PushManager.initialize` + 启动个推服务；
  Job 不启动 `PushKeepAliveService`，避免 `onStartCommand` 反复重排导致 60s 死循环。
- Job 不创建 Activity、不发通知、不挂前台服务，界面上无感知。
- `PushDeliverySession.isEnabled()` 是 Job 的第一道闸门；退出登录后即使 Job 触发也只会 `cancel`。
- `onTaskRemoved` 里也排一次 60s Job，但**不能依赖它**：三星划掉时 `dumpsys activity services`
  的 `lastActivity` 没有记录到划掉时刻，回调大概率来不及送达。真正的兜底是 headless 判断 + Job 心跳。
- 限制：Job 时间不精确，Doze 下可能延后；目标是「把小时级静默压到分钟级」，不是替代秒级重建。

---

## 5. 风险与限制（必须向上说明）

1. **AMS 重启是退避的**。首次约 1s（钉钉实测 1000ms），反复被划掉后延迟会递增（钉钉同期其他服务
   出现 11000ms / 20047ms / 30036ms / 39972ms 的错峰值）。**「上限约 60s」不成立**：三星 SM-G9910
   实测按 4 倍递增，可到 4096000ms（≈68 分钟），见 §4.7。兜底 Job 已覆盖这段静默，但 AMS 本身的
   延迟仍不可配置、不可读取。
   ★本 App 实测：因 `UniPushService` 也拿到调度，出现 1000ms（锚点）与 10999ms（个推）错峰。
2. **拉活到重连之间有断线窗口**（通常 1–5 秒）。这段时间到达的消息能否补收，**取决于个推控制台的
   「离线消息保存时长」配置**——端上改不了。上线前需要去个推控制台确认该值并记录。
3. **用户「强行停止」（设置里）之后，STICKY 也不会重启**。这是 Android 系统行为，无解。
4. **★★三星 autorun 未授权时，本方案完全失效**。此时划掉走 `forceStopPackage`（`MARs #2`），
   STICKY 不生效、App 进入 stopped 状态（连开机广播都收不到）。必须在系统设置里授权自动运行，
   且**重装 App 会导致授权失效**（uid 变化）—— 安装引导/客服话术里必须包含这一步。
   详见 §2.6。
5. **系统通知权限必须开启**。原生层收到透传后会先检查通知权限；权限关闭时不创建系统通知。三星桌面
   数字角标还受 Launcher 的「应用图标角标／显示数字」设置控制，系统不支持数字角标的桌面只能显示圆点。
6. **不能 100% 等价于厂商通道**。这是「显著改善」，不是「彻底解决」。厂商通道由系统级服务投递，
   进程死不死都能收；自建通道永远受进程存活约束。

---

## 6. 验证方法（真机）

前置：重打基座并安装后，登录 → 开启系统通知权限 → 在三星允许自动运行／后台不受限制 →
确认 `vendor == "none"` 设备上服务已启动。

```bash
ADB=/Applications/HBuilderX.app/Contents/HBuilderX/plugins/launcher-tools/tools/adbs/adb

# 1. 确认锚点服务已启动（最终实现必须在主进程；个推连接仍使用 :pushservice）
$ADB shell "dumpsys activity services com.nuwax.app" | grep -E "ServiceRecord|stopIfKilled"

# 2. 从最近任务划掉 App

# 3. 期望看到：kill + 1s 后 Start proc
$ADB logcat -d -v time | grep -E "nuwax" | grep -iE "Killing|Scheduling restart|Start proc"

# 期望输出形如：
#   Killing <pid>:com.nuwax.app:pushservice (adj 500): remove task
#   Killing <pid>:com.nuwax.app (adj 100): remove task
#   Scheduling restart of crashed service ...PushKeepAliveService in 1000ms for start-requested
#   Start proc <newpid>:com.nuwax.app for service {...PushKeepAliveService}
#   随后 SDK 按需恢复 com.nuwax.app:pushservice

# 4. 确认进程回来了且个推服务在跑
$ADB shell "ps -A | grep nuwax"
$ADB shell "dumpsys activity services com.nuwax.app" | grep UniPushService

# 5. 端到端：划掉后从另一台设备发多条 IM 消息
#    - 下拉通知面板应逐条出现系统通知
#    - 支持数字角标的三星 Launcher 应显示 payload.badge 的未读总数，而不是固定 1
#    - 打开 App 后由现有 unread-total 链路清零或校准
```

失败判据：

- 划掉后 30 秒内 `ps -A | grep nuwax` 仍为空：先区分 `remove task` 与 `MARs #2`／force-stop；后者应检查三星自动运行／后台无限制设置，而不是继续改 STICKY 代码。
- 进程已恢复但没有通知：检查通知权限、原生会话闸门、环境、真实透传是否到达及 DCloud 通知失败警告。
- 通知存在但角标不变：检查 payload 是否包含正确 `badge`、Launcher 数字角标开关及 `BadgeHelper` 失败警告。
- 打开 App 后角标未清：检查既有 unread-total 校准链路，不在 headless 接收器里强行写 0。

---

## 7. 不做什么

| 不做 | 原因 |
|---|---|
| **接 FCM** | 国内大量设备无 GMS；`fcmConfigured = false` 已是既有决策 |
| **WebSocket + 本地通知兜底** | 原 `im-push-fallback-plan.md` 的方案，需自建第二条通道与本地通知体系，代价远高于锚点服务 |
| **前台服务 / 常驻通知** | 钉钉 13 个服务 0 个前台服务，证明不是必需；且三星该路径不认 FGS |
| **换极光等其它 SDK** | 极光在国内同样没有三星厂商通道，底层仍是个推同构的 TCP 长连接（既有 §0.5 结论） |
| **在厂商通道设备上启用** | 无收益，且会额外拉起一个常驻进程 |
| **改 `AndroidManifest.xml` 的 `android:persistent`** | 该属性只对系统签名应用有效，第三方声明会被忽略 |

---

## 附：证据出处

| 结论 | 出处 |
|---|---|
| 三星按包名收集待杀进程 | 设备 `services.jar` → `classes3.dex` → `ActivityTaskSupervisor.killTaskProcessesIfPossible` @`4e4530` |
| 逐个 `killLocked("remove task")` | 同上 `classes.dex` → `ActivityManagerService$LocalService.killProcessesForRemovedTask` @`33ce60` |
| 不看 activities 以外状态 | 同上 → `WindowProcessController.shouldKillProcessForRemovedTask` @`5f8eac` |
| 个推返回 NOT_STICKY | `base.apk` → `classes3.dex` → `com.igexin.sdk.PushService.onStartCommand` |
| 个推无 onTaskRemoved / 无 startForeground | 全 dex 检索命中 0 |
| SDK 版本 3.3.7.0 | APK manifest `meta-data GTSDK_VERSION` |
| service 声明属性 | 离线 SDK `uni-push-release.aar/AndroidManifest.xml` |
| 钉钉 STICKY 拉活 | 真机 `logcat` + `dumpsys activity services`（2026-11-24） |
| 电池优化无效 | 真机实测：白名单 + `EXEMPTED` 待机桶下划掉仍被杀（2026-11-24） |
