# 第三方应用分享到「女娲伙伴」可行性与落地方案

- 日期：2026-12-16
- 仓库 / 分支：`nuwax-mobile` / `feat-app-share`
- 目标端：Android、iOS、HarmonyOS NEXT
- 目标交互：在微信、飞书等第三方应用中点击「分享」→ 选择「女娲伙伴」图标 → 唤起女娲伙伴 → **直接打开 `subpackages/pages/im-forward/im-forward` 页面选择接收人** → 发送分享内容。

> 参考链接说明：用户提供的 `https://chat.deepseek.com/share/jm79k3tms42qdbuy5h` 抓取时只返回站点壳，没有正文，无法核对其中的配置和结论；本方案没有采用该链接内容，而是基于 Apple / Android / 华为官方能力、DCloud iOS Extension 说明以及本仓库现有原生插件与打包流程重新评估。

---

## 1. 需求交互定义

### 1.1 目标路径

```text
微信 / 飞书 / 相册 / 文件管理
        │  用户点「分享」→「更多 / 其他应用 / 系统分享」
        ▼
   系统分享面板
        │  点击「女娲伙伴」图标
        ▼
   平台接收层
   ├─ Android：透明 ShareTargetActivity 接收 intent
   ├─ HarmonyOS：EntryAbility 接收 sendData want
   └─ iOS：Share Extension 接收分享项
        │  立即把文本 / 图片 / 文件复制到统一收件箱
        ▼
   唤起女娲伙伴（或回到女娲伙伴）
        │  隐私政策已同意 → 登录状态有效
        ▼
   直接打开 subpackages/pages/im-forward/im-forward
        │  页面上方显示本次分享内容 / 附件摘要
        │  用户选择联系人或群聊
        ▼
   确认发送（可选留言）
        │  上传图片 / 视频 / 文件 → 发送消息
        ▼
   发送结果；清理本次分享
```

**不再新增独立的「分享确认页」作为主流程**。`im-forward` 就是选人页，也是本次分享的确认页：在现有页面顶部补充展示外部来源的分享内容摘要和附件预览，用户直接选人、发送。只有「不支持的内容」「读取失败」「发送失败重试」等异常才在 `im-forward` 上以提示 / 局部状态展示。

### 1.2 各端能否做到「点图标直接唤起 App 到 im-forward」

| 平台 | 点图标后能否直接打开 App | 能否直接进入 `im-forward` | 说明 |
| --- | --- | --- | --- |
| Android | **可以** | **可以** | 系统分享面板通过 `ACTION_SEND` 启动我们的 Activity，Activity 导入数据后启动 / 切回主 App，App 就绪后直接 `navigateTo` 到 `im-forward` |
| HarmonyOS NEXT | **可以** | **可以** | 通过 `EntryAbility` 的 `ohos.want.action.sendData` skill 被系统分享面板唤起，App 就绪后直接进入 `im-forward` |
| iOS | **受 Apple 限制，不能通过公开 API 保证自动唤起主 App** | 打开主 App 后可以 | 系统分享面板里的第三方图标是 Share Extension，不是主 App；Apple 不支持 Share Extension 直接打开宿主 App。打开女娲伙伴后可以直接进入 `im-forward`。若要「点图标自动唤起」，详见 4.2 的取舍 |

### 1.3 微信 / 飞书入口边界

- 微信、飞书自己的分享面板不会接受第三方 App 直接注册图标；只能通过系统分享面板作为目标出现。用户入口通常是「更多」「其他应用」「系统分享」等，具体名称和是否存在取决于来源 App 版本及分享内容类型。
- 如果后续拿到某些来源 App 的鸿蒙版或 Android 版确实不走系统分享面板，只能由对方开放平台或系统级集成解决，客户端无法单方面绕过。
- iOS 上微信等头部 App 在系统分享面板里展示「选人发送」界面，通常是在 Share Extension 内实现了自己的选人 / 发送流程，或者使用了平台特定能力；这不改变 Apple 不允许 Share Extension 通过公开 API 唤起宿主 App 的事实。具体到本需求，见 4.2 的三种 iOS 方案。

### 1.4 第三方平台 AppID / SDK 需求（重点：微信开放平台）

**结论：本需求「从微信 / 飞书等第三方 App 分享到女娲伙伴」是作为系统分享目标的接收方，不需要申请微信开放平台 AppID，不需要集成微信 OpenSDK，也不需要飞书开放平台 AppID。**

| 场景 | 是否需要微信开放平台移动应用 AppID / OpenSDK | 说明 |
| --- | --- | --- |
| **本需求：从微信分享到女娲伙伴** | **不需要** | 微信只负责调用 Android 系统分享 / iOS 系统分享面板 / 鸿蒙 Share Kit；目标 App 通过 `ACTION_SEND`、Share Extension 或 `sendData` skill 接收。系统不认识也不校验微信 OpenSDK，无需 `WXApi.registerApp`、签名校验或开放平台审核 |
| 从女娲伙伴主动分享到微信 | 需要 | 走微信 OpenSDK：移动应用 AppID、`WXApi.registerApp`、Android 包名 + 签名指纹、iOS Bundle ID + Universal Link 等在开放平台登记；仓库现有 `docs/integration/app-native-pay-integration.md` 与 `uni_modules/nuwax-android-native-pay` 属于支付 / 拉起小程序链路，不要直接当作分享链路配置 |
| 微信登录、微信支付、拉起微信小程序 | 需要 | 已有独立接入文档和原生 SDK 配置，与本分享接收功能无直接依赖 |
| 在微信内点击网页 / 卡片链接打开女娲伙伴 | 视实现方式 | 通用链接（iOS Universal Links / Android App Links）是系统链接能力；微信内网页和自定义分享卡片若需要「打开 App」按钮，通常还要微信开放平台移动应用 + JS-SDK / 开放标签能力，属于链接唤起需求，不是系统分享目标需求 |
| 飞书分享到女娲伙伴 | 不需要飞书开放平台 AppID | 飞书调用系统分享面板时，由系统路由到目标 App；飞书开放平台应用是机器人、文档、消息 API 等能力，不是系统分享目标注册 |
| 鸿蒙系统分享到女娲伙伴 | 不需要华为额外分享权限 / 第三方 AppID | 只需在 `module.json5` 声明 `ohos.want.action.sendData` skill；不申请 Share Kit 特限权限，按正常应用签名上架即可 |

因此：

- **不需要为了接收微信分享去微信开放平台新建“移动应用”或申请 AppID**；也不要为此引入 `wechat-sdk-android` / `WeChatOpenSDK` 到分享插件里。
- 仓库 `manifest.json` 中的 `mp-weixin.appid` 是微信小程序平台配置，与 App 接收系统分享无关；Android 现有微信支付插件里的 OpenSDK 和 `WXEntryActivity` 也只服务于支付 / 拉起小程序，不要误认为分享目标必须依赖它们。
- 需要补充的第三方侧工作只有 **真机验证微信 / 飞书各版本是否提供系统分享入口**；这属于来源 App 的产品行为，无法通过微信开放平台 AppID 或后台配置改变。
- 若后续需求扩展为「分享到微信」「微信内直接打开女娲伙伴」，再单独走微信开放平台流程，并核对现有移动应用登记信息是否可复用。

---

## 2. 总体架构

### 2.1 统一收件箱协议

三端原生接收层只负责「收内容 + 落收件箱 + 拉起 / 提示 App」，不直接拼业务消息。业务 JS 从收件箱取出内容后构造 `ImForwardSession`，直接进入现有 `im-forward` 发送。

```text
<inboxRoot>/<shareId>/
  manifest.json
  files/
    <random-id>.jpg
    <random-id>.pdf
```

- Android：`context.filesDir/share-inbox/`
- HarmonyOS：`context.filesDir/share-inbox/`
- iOS：App Group 容器 `group.com.nuwax.app/ShareInbox/`
- `shareId`：UUID，由接收层生成。
- 所有文件使用随机落盘名，原始文件名只作为展示名保存。
- manifest 最后原子写入（先写 `.tmp` 再重命名）；没有完整 manifest 的目录视为无效并清理。
- 主 App 启动时清理超过 7 天未消费的目录。

`manifest.json` 建议结构：

```json
{
  "schemaVersion": 1,
  "id": "6e2d3c1b-8f7a-4f5d-9c2b-1a2b3c4d5e6f",
  "createdAt": 1790000000000,
  "items": [
    {
      "kind": "text",
      "text": "一段文字"
    },
    {
      "kind": "url",
      "url": "https://example.com/article",
      "text": "标题或附带说明"
    },
    {
      "kind": "image",
      "fileName": "IMG_0001.jpg",
      "mime": "image/jpeg",
      "size": 123456,
      "localPath": "files/6f1c.jpg"
    },
    {
      "kind": "file",
      "fileName": "周报.docx",
      "mime": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "size": 234567,
      "localPath": "files/2c9e.docx"
    }
  ]
}
```

统一约束：

- 一期支持文本、链接、图片（最多 9 张）、视频（最多 1 个）、文件（最多 10 个）；单次最多 10 个条目。
- 建议单文件限制 50 MB、单次总量 100 MB，文本限制 20,000 字符；最终值按上传服务端能力和真机测试确定，集中配置在共享协议里。
- `localPath` 只能是收件箱内的相对路径，拒绝 `..`、绝对路径和符号链接。
- 不保存来源 App 包名、账号等隐私信息；诊断日志只记录条目数、大小、错误码，不记录正文和文件内容。
- 未知字段忽略；`schemaVersion` 不兼容时提示升级 App，不崩溃。

### 2.2 原生层与业务层分工

建议新增 UTS 插件：

```text
uni_modules/nuwax-share-target/
  package.json
  utssdk/interface.uts
  utssdk/app-android/
    config.json
    AndroidManifest.xml
    index.uts
    src/com/nuwax/share/...
  utssdk/app-ios/
    config.json
    index.uts
    ShareInboxBridge.swift
    UTS.entitlements
    Plugins/NuwaxShare.appex/        # 构建、签名后放入，见 4.2
  utssdk/app-harmony/
    config.json
    index.uts
    ShareInboxBridge.ets
```

业务层新增 / 修改：

- 新增 `utils/share/incomingShare.uts`：读取统一收件箱、解析并去重、隐私 / 登录门禁、创建 `ImForwardSession`、直接跳转 `im-forward`。
- 修改 `utils/im/imForwardSession.uts`：增加外部分享模式及附件数据。
- 修改 `subpackages/pages/im-forward/im-forward.uvue`：顶部展示外部分享内容摘要 / 附件预览；发送时上传附件并调用现有 IM 接口；处理发送成功 / 失败 / 放弃后的收件箱清理。
- 修改 `App.uvue`：在隐私同意、登录有效、根页面就绪后消费待处理分享；与现有扫码登录 `appScheme` / `appLink` 逻辑并存。

---

## 3. App 业务层（三端共用）

### 3.1 从收件箱到 `im-forward`

1. 原生接收层写入收件箱；Android / Harmony 直接拉起或切回 App；iOS 在合规方案下由用户打开 App（或使用 4.2 的可选直开方案）。
2. App 启动 / 回前台后，在 **隐私政策已同意** 的前提下调用 `incomingShare.uts` 读取待处理分享。
3. **登录检查**：
   - 已登录：构造 `ImForwardSession`，调用 `uni.navigateTo({ url: "/subpackages/pages/im-forward/im-forward" })`。
   - 未登录：保留收件箱，走现有登录流程；登录成功后消费并直接进入 `im-forward`。如果用户取消登录，不立即反复弹起，保留到下次登录或下次启动；超期清理。
4. **冷启动 / 根页面时序**：参考现有扫码登录由 tab-shell 固定根页面统一处理待跳转动作的做法，等根页面 ready 后再 `navigateTo`，不能在 `App.onLaunch` 阶段直接跳转导致登录页、首页和 tab-shell 状态错乱。
5. **去重**：按 `shareId` 去重；`App.onShow` 可能多次触发，不能重复压入 `im-forward`。
6. **已有页面栈**：如果当前已经在 `im-forward` 或有其他弹窗，需约定策略；一期建议新分享排队，当前转发页结束后再消费下一条，或提供「新的分享已收到」的提示，避免直接覆盖用户正在编辑的留言和目标选择。
7. **空内容 / 不支持内容**：收件箱有效但没有可发送条目时，提示「暂不支持该分享内容」并清理，不再打开 `im-forward`。

### 3.2 `ImForwardSession` 扩展

当前 `utils/im/imForwardSession.uts` 的 `mode == "share"` 只支持 `shareTitle` 和 `shareBody` 文本；需要增加外部分享模式和附件：

```text
ImForwardSession
  mode = "incoming_share"
  shareId
  shareTitle                  # 顶部上下文条标题，如「来自外部分享」或首段文本摘要
  shareBody                   # 合并后的文本 / 链接正文
  incomingAttachments[]       # 本地待上传的图片 / 视频 / 文件
    kind                      # image / video / audio / file
    fileName
    mime
    size
    localPath                 # 已在 App 可读的沙盒路径
```

需求点：

- `shareBody` 由 manifest 中的文本和链接按原顺序合并；纯链接保留 URL，不自动抓取网页内容。
- 图片 / 视频 / 文件复制到主 App 可读的沙盒路径后再交给上传链路；iOS 要先把文件从 App Group 容器复制到 App cache，避免 `uni.uploadFile` 对 App Group 外部路径兼容问题。
- `ImForwardSession` 仍走现有模块级一次性暂存；`im-forward` 的 `onLoad` 取走后立即清空，返回重进不会拿到旧分享。

### 3.3 `im-forward` 页面改造

现有 `im-forward` 已经有：

- 顶部返回按钮、上下文条（`contextModeText` / `contextCountText`）；
- 可选留言输入框（`commentText`，500 字）；
- 联系人 / 会话搜索、最近会话、联系人列表；
- 底部发送按钮（支持多选目标）；
- `handleSubmit` 中逐目标串行发送和失败提示。

需要增加：

1. **上下文条**：`mode == "incoming_share"` 显示「分享到女娲」或「来自外部分享」+ 内容摘要，让用户确认正在转发什么；用户选择联系人的交互与现有转发完全一致。
2. **附件预览区**：放在上下文条下方 / 留言框上方，显示图片缩略图（最多 9 张）、视频封面或文件卡片（文件名、大小、类型）。文本 / 链接直接显示在摘要或预览卡中；不在本页做复杂编辑，保持选人流程简单。
3. **发送逻辑**：
   - 目标解析沿用现有逻辑：已有会话直接用 `convId`，搜索命中的联系人按需调用 `apiImCreateP2pConversation`。
   - 选填留言仍按现有语义先发一条 text 消息；留言失败的目标跳过本次分享内容，与原逻辑一致。
   - **附件只上传一次**：通过 `utils/fileUploader.uts` 的 `uploadSingleFile` 上传本次分享的本地附件，拿到 URL、大小、MIME 后复用到多个目标；不要每个目标重复上传。
   - 文本 / 链接：`apiImSendTextMsg`；
   - 图片 / 视频：按现有契约使用 `apiImSendMediaMsg` 或 `apiImSendRichTextMsg`；
   - 普通文件：`apiImSendMediaMsg`（`msgType = "file"`），多个文件逐条发送。
   - 每个「目标 + 条目」生成独立且稳定的 `clientMsgId`，弱网重试复用同一个幂等键，防止重复发送。
   - 保持逐目标串行发送，避免触发 `IM_20005` 限流；发送后沿用现有 `ImMessageSent` 事件刷新会话列表。
4. **结果与清理**：
   - 全部目标发送成功：`finishShare(shareId, true)` 删除收件箱文件，提示发送成功并返回。
   - 部分目标失败或上传失败：保留收件箱和已上传结果，页面停留在 `im-forward` 供重试，不清空内容。
   - 用户主动返回 / 放弃：二次确认后 `finishShare(shareId, true)` 清理，避免下次打开 App 又自动弹旧分享。
   - App 在发送前被杀：收件箱保留，下次进入 App 重新进入 `im-forward` 或按 TTL 清理；不能丢内容。
5. **失败状态**：上传失败、文件不存在、权限失效等，在 `im-forward` 内显示可重试提示，不返回空白的原页面。

### 3.4 隐私、登录与安全

- 未同意隐私政策时：不读取、不展示分享内容；收件箱暂存，同意后再消费。
- 未登录时：保留收件箱，登录后继续进入 `im-forward`。
- 导出组件都是外部入口（Android Activity、iOS Share Extension、鸿蒙分享 skill），必须按不可信输入处理：限制数量 / 大小 / 文本长度、拒绝路径穿越、校验 MIME、不执行分享文件、不自动访问分享链接。
- 收件箱只存在 App 私有沙盒 / App Group，不写公共存储，不依赖额外存储权限。

---

## 4. 各平台实现方案

### 4.1 Android

#### 4.1.1 达到的交互

用户在其他 App 分享面板点击「女娲伙伴」→ 透明收件 Activity 短暂导入数据（大文件显示导入提示）→ 直接打开或切回女娲伙伴 → 直接出现 `subpackages/pages/im-forward/im-forward` 选人页 → 选人发送。支持冷启动、温启动、App 已在前台时接收。

#### 4.1.2 配置与代码步骤

**步骤 1：注册分享目标 Activity**

在 `uni_modules/nuwax-share-target/utssdk/app-android/AndroidManifest.xml` 中声明导出的透明 Activity：

```xml
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="uts.sdk.modules.nuwaxShareTarget">
  <application>
    <activity
      android:name="com.nuwax.share.ShareTargetActivity"
      android:exported="true"
      android:theme="@android:style/Theme.Translucent.NoTitleBar"
      android:excludeFromRecents="true"
      android:noHistory="true">
      <intent-filter>
        <action android:name="android.intent.action.SEND" />
        <category android:name="android.intent.category.DEFAULT" />
        <data android:mimeType="text/plain" />
        <data android:mimeType="text/html" />
        <data android:mimeType="image/*" />
        <data android:mimeType="video/*" />
        <data android:mimeType="audio/*" />
        <data android:mimeType="application/*" />
      </intent-filter>
      <intent-filter>
        <action android:name="android.intent.action.SEND_MULTIPLE" />
        <category android:name="android.intent.category.DEFAULT" />
        <data android:mimeType="image/*" />
        <data android:mimeType="video/*" />
        <data android:mimeType="audio/*" />
        <data android:mimeType="application/*" />
      </intent-filter>
    </activity>
  </application>
</manifest>
```

说明：

- `android:exported="true"` 必须开启，否则分享面板无法启动。
- MIME 先覆盖文本、图片、视频、音频和 `application/*`（含 PDF / Office / `application/octet-stream`）。真机发现微信 / 飞书文件使用其他 MIME 时再补充；只有确实需要任意文件时才加 `*/*`，并在代码里严格校验，避免联系人、日历等无关分享也出现入口。
- 不需要新增 Android 权限；来源 `content://` URI 的读权限由分享临时授予。

**步骤 2：实现透明收件 Activity**

`ShareTargetActivity` 不承载业务 UI：

1. 校验 action 为 `ACTION_SEND` 或 `ACTION_SEND_MULTIPLE`。
2. 读取 `EXTRA_TEXT`、`EXTRA_SUBJECT`、`EXTRA_TITLE`、`EXTRA_STREAM`（单个 `Uri` 或 `ArrayList<Uri>`）以及 `intent.clipData`，去重。
3. 在 Activity 存活期间立即用 `contentResolver.openInputStream(uri)` 复制到 `filesDir/share-inbox/<uuid>/files/`。不能只保存 `content://` URI，来源 App 退出后临时权限会失效。
4. 文件名优先取 `OpenableColumns.DISPLAY_NAME`，MIME 取 `contentResolver.getType(uri)`，取不到按扩展名兜底；限制条目数和大小；处理 `SecurityException`、空流、0 字节。
5. 原子写入 `manifest.json`。
6. 拉起或切回主 App：
   - 若最近任务中有本 App 任务，参考现有 `MeetingReturnActivity.kt` 中 `ActivityManager.appTasks` + `moveToFront()` 的方式把任务移到前台；
   - 否则使用 `packageManager.getLaunchIntentForPackage(packageName)`，加 `FLAG_ACTIVITY_NEW_TASK | FLAG_ACTIVITY_SINGLE_TOP` 启动。
   - 当前 APK 合并清单中的启动 Activity 是 `com.nuwax.app.MainActivity`，以重新打包后的合并清单为准。
7. `finish()` 自己；透明 Activity 不进入最近任务和返回栈。

复制大文件时在后台线程执行，超过 300ms 显示轻量导入提示，复制完成后再启动主 App；不要复制未完成就 `finish()`。

**步骤 3：UTS 接口与 App 跳转**

- `utssdk/app-android/index.uts` 读取 `filesDir/share-inbox/` 下的 manifest 并返回给 JS。
- App 就绪后由 `incomingShare.uts` 构造 `ImForwardSession`，直接 `uni.navigateTo` 到 `/subpackages/pages/im-forward/im-forward`。
- 冷启动由 tab-shell 就绪后跳转；温启动由 `App.uvue onShow` 触发；App 已在前台时注意由原生桥接事件或下一次 onShow 消费，避免漏触发。
- 用 `shareId` 去重；发送成功或用户放弃后清理目录。

**步骤 4：打包验收**

- 新增原生 Activity 必须重新生成自定义基座 / 正式包；旧基座和旧安装包不会生效。
- 打包后用 `aapt2 dump xmltree <apk> --file AndroidManifest.xml` 确认 `ShareTargetActivity` 和两个 intent-filter 存在。
- 仓库当前 Android 出包入口为 `make android-tester` / `make base-android` / 云打包等，按团队当前发布方式重新出包。

---

### 4.2 iOS

#### 4.2.1 平台限制与目标交互的冲突

目标交互是「点分享面板里的女娲伙伴图标 → 直接唤起女娲伙伴 → 直接进入 im-forward」。在 iOS 上：

- 系统分享面板里的第三方图标是 **Share Extension**，不是主 App 本身。
- Apple 官方明确表示：Share Extension 没有受支持的方式直接启动宿主 App；`NSExtensionContext.open` 对 Share Extension 不生效或返回失败。
- 常见绕过是遍历响应链获取 `UIApplication` 并调用 `openURL:`，虽然部分 iOS 版本可用，但属于未公开能力，存在系统版本变化失效和 App Store 审核风险。

因此 iOS 有三种取舍，必须先由产品选择：

| 方案 | 交互 | 合规性 / 风险 | 实现成本 | 是否打开主 App 到 im-forward |
| --- | --- | --- | --- | --- |
| **A. 合规队列（基线和推荐）** | 点图标进入分享扩展轻量页 → 点保存 → 扩展写入 App Group → 提示用户打开女娲伙伴 → 用户手动切回 App 后直接进入 `im-forward` | 高，完全使用公开能力 | 中 | 打开 App 后直接进入；**不能自动唤起 App** |
| **B. 非公开 API 尝试直开（风险选项）** | 点图标 → 扩展写入 App Group → 尝试用未公开 `openURL` 打开 `nuwax://open` → 成功则直接唤起 App 并进入 `im-forward`；失败回落到 A | 低：不受支持、有审核和系统版本风险 | 中 | 成功时可以；不能作为所有 iOS 版本的保证 |
| **C. 扩展内选人发送（类微信）** | 点图标 → 在 Share Extension 内展示原生选人页 → 直接调接口发送 → 显示发送结果 / 返回来源 App | 中高，需在扩展内维护登录态、网络和上传；扩展内存 / 执行时间受限 | 高 | 不打开主 App，不复用 im-forward Vue 页面 |

说明：

- 如果产品要求**严格和微信分享面板一样**（点图标 → 选人 → 发送），对应的是方案 C：工作集中在 Share Extension 内原生实现联系人 / 会话列表、登录凭证共享（Keychain Access Group）、上传和发送，不能复用 `im-forward` 页面，且大视频 / 大文件在扩展内上传容易受内存和执行时间限制。该方案与「打开女娲伙伴后进入 im-forward」的目标不一致。
- 如果产品要求**打开女娲伙伴并直接进入 im-forward**，iOS 只能选择方案 A（多做一次手动打开 App）或接受方案 B 的风险。
- 建议一期采用 **方案 A**；Android / Harmony 实现完整直达，iOS 先完成合规的「打开 App 后直达 im-forward」，把方案 B 作为单独评审的可选增强，不写入一期必达验收。

#### 4.2.2 方案 A / B 共用的工程配置

当前项目主 App：

- Bundle ID：`com.nuwax.app`
- 现有 App Group：`group.com.nuwax.app`（仓库中的 `MeetingBroadcast.appex`、Live Activity 已使用，需在 Apple Developer 确认主 App ID 已启用并包含该组）
- iOS 部署目标：15.0
- 现有扩展参考：`nativeResources/ios/ios-extension.json`、`uni_modules/nuwax-livekit/utssdk/app-ios/Plugins/MeetingBroadcast.appex`、`scripts/ios-broadcast/prepare_cloud.py`、`scripts/voice-note/prepare-live-activity-cloud.py`

#### 当前 iOS 签名准备状态（2026-12-16 核对）

开发模式与正式发布描述文件均已放入 `nativeResources/ios/`：

```text
nativeResources/ios/NuwaxShareDevelopment.mobileprovision   # 开发 / 自定义基座 / 调试包
nativeResources/ios/NuwaxShareDistribution.mobileprovision  # 正式发布 / App Store
```

读取两份描述文件元数据核对结果：

| 检查项 | Development | Distribution | 状态 |
| --- | --- | --- | --- |
| 描述文件路径 | `nativeResources/ios/NuwaxShareDevelopment.mobileprovision` | `nativeResources/ios/NuwaxShareDistribution.mobileprovision` | ✅ 均已被 `.gitignore` 忽略，不会误提交 |
| Name | `NuwaxShareDevelopment` | `NuwaxShareDistribution` | ✅ 命名清晰，开发 / 发布分离 |
| 当前 UUID | `1d8c273a-a2ee-46fa-82b2-7aef3c16c508` | `81854294-277d-42cb-ba27-381857816861` | 重新生成描述文件后 UUID 会变化，构建脚本应以实际文件解析结果为准 |
| Team ID | `89GQ2RJVW7` | `89GQ2RJVW7` | ✅ 与现有主 App / 广播扩展一致 |
| App ID | `89GQ2RJVW7.com.nuwax.app.share` | `89GQ2RJVW7.com.nuwax.app.share` | ✅ 扩展 Bundle ID 正确 |
| 签名类型 | `get-task-allow = true`，包含 5 台已登记设备 | `get-task-allow = false`，无 `ProvisionedDevices`，含 `beta-reports-active` | ✅ 开发包用 Development；App Store 正式包用 Distribution |
| 有效期 | 到期 `2027-12-16` | 到期 `2027-08-06` | ✅ 均未过期；到期前需重新生成并替换 |
| **App Groups** | `["group.com.nuwax.app"]` | `["group.com.nuwax.app"]` | ✅ 两份均已授权，扩展可访问共享收件箱 |

说明：

- `NuwaxShareDevelopment.mobileprovision` 包含 5 台登记设备，只用于开发 / 自定义基座 / 真机调试；新增测试设备时要重新生成。
- `NuwaxShareDistribution.mobileprovision` 是 App Store 发行描述文件（无开发设备、`get-task-allow=false`），不能直接装到未通过 TestFlight / App Store 分发的开发设备上；正式包归档和上架必须用它，不能用 Development 文件替代。
- 如果后续需要 **Ad Hoc / 企业分发**，当前仓库还没有对应文件，需要单独生成并同样勾选 `group.com.nuwax.app`。
- 当前两份描述文件已满足开发调试与 App Store 发布前置条件。仍需确认主 App `com.nuwax.app` 对应的开发描述文件和发行描述文件都包含 `group.com.nuwax.app`（广播扩展已经在使用该组，换机器或重新生成描述文件时要回查）。
- 后续重新生成描述文件时，要确保 App ID `com.nuwax.app.share` 仍勾选 App Groups 和 `group.com.nuwax.app`；`scripts/ios-share/prepare_cloud.py` 应复用 `scripts/ios-broadcast/prepare_cloud.py` 的 `validate_profile` 逻辑，按开发 / 发行模式校验 App Group、Bundle ID、签名类型和设备限制，不符合时构建直接失败。

新增配置：

| 项目 | 建议值 | 说明 |
| --- | --- | --- |
| 分享扩展 Bundle ID | `com.nuwax.app.share` | 必须是主 App Bundle ID 的子标识符 |
| 开发描述文件 | `nativeResources/ios/NuwaxShareDevelopment.mobileprovision` | 已放入，已包含 `group.com.nuwax.app`，用于开发调试 / 自定义基座 |
| 正式发布描述文件 | `nativeResources/ios/NuwaxShareDistribution.mobileprovision` | 已放入，已包含 `group.com.nuwax.app`，用于 App Store / 正式发布 |
| Ad Hoc 描述文件 | 如需要另行生成 | 当前未提供；生成时同样要求勾选 `group.com.nuwax.app` |
| App Group | 复用 `group.com.nuwax.app` | 主 App 与扩展 entitlements 都要包含，且开发 / 发行描述文件都要授权 |
| 扩展类型 | Share Extension | `NSExtensionPointIdentifier = com.apple.share-services` |

操作步骤：

1. 开发与正式发布描述文件均已配置完成；实现时确认主 App ID `com.nuwax.app` 的开发描述文件和发行描述文件也包含 `group.com.nuwax.app`。
2. App Store 正式包使用 `NuwaxShareDistribution.mobileprovision`；如后续需要 Ad Hoc 分发，再单独生成对应描述文件并确保勾选 `group.com.nuwax.app`。
3. 扩展描述文件 Team 必须与主 App、广播扩展一致（当前为 `89GQ2RJVW7`）；开发设备变更后重新生成 Development 描述文件并同步到打包机器，正式描述文件到期前也要提前续期。
4. 在 Xcode 创建 Share Extension target `NuwaxShare`，产出 `NuwaxShare.appex`，部署目标 15.0，Bundle ID 填 `com.nuwax.app.share`。
5. 扩展和主 App 签名 entitlements 都加入：
   ```xml
   <key>com.apple.security.application-groups</key>
   <array>
     <string>group.com.nuwax.app</string>
   </array>
   ```
   主 App 对应插件新增 `UTS.entitlements`；打包后用 `codesign -d --entitlements :-` 回读确认，不能只看配置文件。
6. 扩展 `Info.plist` 配置：

```xml
<key>NSExtension</key>
<dict>
  <key>NSExtensionPointIdentifier</key>
  <string>com.apple.share-services</string>
  <key>NSExtensionPrincipalClass</key>
  <string>$(PRODUCT_MODULE_NAME).ShareViewController</string>
  <key>NSExtensionAttributes</key>
  <dict>
    <key>NSExtensionActivationRule</key>
    <dict>
      <key>NSExtensionActivationSupportsText</key>
      <true/>
      <key>NSExtensionActivationSupportsWebURLWithMaxCount</key>
      <integer>1</integer>
      <key>NSExtensionActivationSupportsImageWithMaxCount</key>
      <integer>9</integer>
      <key>NSExtensionActivationSupportsMovieWithMaxCount</key>
      <integer>1</integer>
      <key>NSExtensionActivationSupportsFileWithMaxCount</key>
      <integer>10</integer>
    </dict>
  </dict>
</dict>
```

7. 把签名后的 `.appex` 放到 `uni_modules/nuwax-share-target/utssdk/app-ios/Plugins/NuwaxShare.appex`，并在 `nativeResources/ios/ios-extension.json` 增加节点（保留原有广播和 Live Activity 条目）：

```json
{
  "NuwaxShare.appex": {
    "identifier": "com.nuwax.app.share",
    "profile": "NuwaxShareDevelopment.mobileprovision",
    "entitlements": {
      "com.apple.security.application-groups": [
        "group.com.nuwax.app"
      ]
    }
  }
}
```

说明：

- 上面的示例是开发 / 自定义基座配置，`profile` 使用 `NuwaxShareDevelopment.mobileprovision`；App Store 发布准备阶段应把 `profile` 切换为 `NuwaxShareDistribution.mobileprovision`（由 `scripts/ios-share/prepare_cloud.py` 按开发 / 发布模式自动写入），不能继续引用 Development 描述文件。
- 当前仓库的 `nativeResources/ios/ios-extension.json` 还没有 `NuwaxShare.appex` 节点，待 `.appex` 产出并准备接入云打包时再加；两份描述文件都已经包含 `group.com.nuwax.app`，可直接分别作为开发包和正式包的 profile。
- 两份 `.mobileprovision` 路径都在 `.gitignore` 忽略列表内（`/nativeResources/ios/*.mobileprovision`），换机器或交接时从受控签名渠道同步，不要强行提交。

8. 参考 `scripts/ios-broadcast/prepare_cloud.py` / `scripts/voice-note/prepare-live-activity-cloud.py` 新建 `scripts/ios-share/prepare_cloud.py` 和 `check_package.py`：
   - 校验 Bundle ID、可执行文件、`CFBundleShortVersionString` / `CFBundleVersion` 与 `manifest.json` 对齐、描述文件和签名；
   - 校验描述文件：`application-identifier` 为 `<Team>.com.nuwax.app.share`（当前 Team 为 `89GQ2RJVW7`），且 `Entitlements.com.apple.security.application-groups` 包含 `group.com.nuwax.app`；开发描述文件 `NuwaxShareDevelopment.mobileprovision` 和发行描述文件 `NuwaxShareDistribution.mobileprovision` 均已通过该检查，脚本仍需在缺失时明确报错；
   - 校验开发 / 正式包类型是否匹配描述文件（Development 对应 `get-task-allow = true` 且有开发设备；App Store 对应 `get-task-allow = false` 且没有 `ProvisionedDevices`，复用 `validate_profile(app_store=True)` 规则）；
   - 把 `.appex` 和对应 `.mobileprovision` 放到项目路径并更新 `ios-extension.json`，开发与发布分别使用对应 profile；
   - 构建后校验 IPA 的 `PlugIns/NuwaxShare.appex`、主 App 与扩展的 App Group entitlement。
9. 仓库当前本地 tester 的打包脚本只针对广播扩展做了专门嵌入（`scripts/packaging/ios/embed-ios-broadcast.py`、`verify-ios-tester.py` 等），不会自动嵌入新 `.appex`；需要仿照或泛化，确保本地基座、`make ios-tester` 和云打包三条路径都能正确嵌入并校验 `NuwaxShare.appex`。
10. DCloud 云打包只消费已签名 `.appex`，不会编译扩展源码；缺少 `ios-extension.json` 节点时扩展会被忽略。每次 App 版本变化后要重新生成或 retag 匹配版本的扩展。

#### 4.2.3 原生工程与源码目录

建议仿照现有 `scripts/ios-broadcast/` 的做法，新增一个独立导出 `.appex` 的原生工程；主 App 仍由 HBuilderX / uni-app x 构建：

```text
native/ios-share/
  HostApp.swift                  # 仅用于生成可导出的扩展工程，不安装
  ShareViewController.swift      # 分享扩展 UI 和内容解析
  ShareInboxWriter.swift         # App Group 写入和 manifest 模型
scripts/ios-share/
  Gemfile                        # 可复用 ios-broadcast 的 xcodeproj / cocoapods
  generate.rb                    # 生成 NuwaxShareHost + NuwaxShare 工程
  prepare_cloud.py               # 校验、签名检查、stage 给云打包
  check_package.py               # 审计 stage 输入和最终 IPA
uni_modules/nuwax-share-target/
  package.json                   # client App: app-ios = y
  utssdk/interface.uts
  utssdk/app-ios/
    config.json                  # deploymentTarget: 15.0
    index.uts                    # 暴露 listPendingShares / finishShare
    ShareInboxBridge.swift       # 主 App 读取 App Group 收件箱
    UTS.entitlements             # 主 App 的 App Group entitlement
    Plugins/NuwaxShare.appex/    # 构建、签名后的扩展产物（不入 Git）
```

配置要点：

- `uni_modules/nuwax-share-target/utssdk/app-ios/config.json` 与现有插件一致，`deploymentTarget` 设为 `15.0`，支持 `arm64`（模拟器可按仓库现有插件补 `x86_64`）。
- 主 App 侧 `UTS.entitlements` 至少包含：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>com.apple.security.application-groups</key>
    <array>
      <string>group.com.nuwax.app</string>
    </array>
  </dict>
</plist>
```

- `.gitignore` 需要补充分享插件的扩展产物忽略目录（仓库现有 `.gitignore` 已忽略广播和 Live Activity 插件的 `Plugins/`，尚未包含本插件）：

```gitignore
/uni_modules/nuwax-share-target/utssdk/app-ios/Plugins/
```

- `nativeResources/ios/*.mobileprovision` 已在 `.gitignore` 中；`NuwaxShareDevelopment.mobileprovision` 和 `NuwaxShareDistribution.mobileprovision` 都只保留在构建机器本地，换机器时从受控签名渠道同步。

#### 4.2.4 Share Extension 原生实现

##### 4.2.4.1 Xcode target 与构建参数

生成的工程包含两个 target：

| target | 类型 | Bundle ID | 作用 |
| --- | --- | --- | --- |
| `NuwaxShareHost` | Application | `com.nuwax.app`（或用于导出扩展的宿主标识） | 仅作为扩展宿主用于 Archive / 导出 `.appex`，不替代正式 App |
| `NuwaxShare` | App Extension（Share Extension） | `com.nuwax.app.share` | 真正出现在系统分享面板的扩展，产出 `NuwaxShare.appex` |

`NuwaxShare` target 关键 build settings：

```text
PRODUCT_BUNDLE_IDENTIFIER = com.nuwax.app.share
PRODUCT_NAME = NuwaxShare
SWIFT_VERSION = 5.0
IPHONEOS_DEPLOYMENT_TARGET = 15.0
TARGETED_DEVICE_FAMILY = 1,2
DEVELOPMENT_TEAM = 89GQ2RJVW7
CODE_SIGN_STYLE = Manual
PROVISIONING_PROFILE_SPECIFIER = NuwaxShareDevelopment
CODE_SIGN_ENTITLEMENTS = NuwaxShare/NuwaxShare.entitlements
INFOPLIST_FILE = NuwaxShare/NuwaxShare-Info.plist
APPLICATION_EXTENSION_API_ONLY = YES
SKIP_INSTALL = YES
MARKETING_VERSION = 1.4.3        # 从 manifest.json versionName 读取
CURRENT_PROJECT_VERSION = 143    # 从 manifest.json versionCode 读取
```

版本号必须与 `manifest.json` 一致；`generate.rb` 应从 `manifest.json` 读取 `versionName`、`versionCode` 写入，不要在脚本里写死（当前 `manifest.json` 为 `1.4.3` / `143`）。

`NuwaxShare` 的 `Info.plist` 关键内容：

```xml
<key>CFBundleDisplayName</key>
<string>女娲伙伴</string>
<key>CFBundleIdentifier</key>
<string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
<key>CFBundleExecutable</key>
<string>$(EXECUTABLE_NAME)</string>
<key>CFBundleName</key>
<string>$(PRODUCT_NAME)</string>
<key>CFBundlePackageType</key>
<string>XPC!</string>
<key>CFBundleShortVersionString</key>
<string>$(MARKETING_VERSION)</string>
<key>CFBundleVersion</key>
<string>$(CURRENT_PROJECT_VERSION)</string>
<key>NSExtension</key>
<dict>
  <key>NSExtensionPointIdentifier</key>
  <string>com.apple.share-services</string>
  <key>NSExtensionPrincipalClass</key>
  <string>$(PRODUCT_MODULE_NAME).ShareViewController</string>
  <key>NSExtensionAttributes</key>
  <dict>
    <key>NSExtensionActivationRule</key>
    <dict>
      <key>NSExtensionActivationSupportsText</key>
      <true/>
      <key>NSExtensionActivationSupportsWebURLWithMaxCount</key>
      <integer>1</integer>
      <key>NSExtensionActivationSupportsImageWithMaxCount</key>
      <integer>9</integer>
      <key>NSExtensionActivationSupportsMovieWithMaxCount</key>
      <integer>1</integer>
      <key>NSExtensionActivationSupportsFileWithMaxCount</key>
      <integer>10</integer>
    </dict>
  </dict>
</dict>
```

`NuwaxShare.entitlements` 必须包含 `group.com.nuwax.app`；`NuwaxShareHost.entitlements` 也应包含同一 App Group，保证导出阶段签名和 App Group 校验一致。

##### 4.2.4.2 内容解析与写入 App Group

`ShareViewController`（Swift，UIKit）职责：

1. 在 `viewDidLoad` 中展示轻量加载状态，读取 `extensionContext?.inputItems` 中的所有 `NSExtensionItem.attachments`（`NSItemProvider`）。
2. 按以下优先级解析每个 provider，避免同一条内容被重复识别：
   - `UTType.fileURL` / 文件 URL：普通文件；
   - `UTType.image`：图片；
   - `UTType.movie`：视频；
   - `UTType.url` 且非文件 URL：链接；
   - `UTType.plainText` / `UTType.text`：文本；
   - 其他未知类型：按普通文件或跳过。
3. 文件类内容调用 `loadFileRepresentation` / `loadItem` 获取临时 URL，**在回调返回前立即复制**到 `ShareInbox/<uuid>/files/`；临时 URL 在回调结束后可能失效。不要一次性把大文件读成 `Data`。
4. 文本类内容调用 `loadItem` / `loadDataRepresentation`，处理 UTF-8、UTF-16 编码回退；链接保留原始 URL 和可选标题。
5. 限制条目数量（最多 10 个）、图片 9 张、视频 1 个、单文件和总大小；单条读取超时建议 15 秒，失败条目记录错误并允许用户跳过。
6. 生成 `ShareManifest`，原子写入 `manifest.json`（先写临时文件或使用 `.atomic` 写入，最后写入 manifest）。
7. 扩展 UI 状态：
   - 加载中：显示进度；
   - 加载完成：显示内容摘要（文本、图片数量、文件列表）和「保存到女娲伙伴」按钮；
   - 保存成功：方案 A 显示「已保存，请打开女娲伙伴选择接收人」，用户点完成后调用 `completeRequest` 返回来源 App；方案 B 在这里尝试打开主 App，失败回落同样提示；
   - 失败 / 取消：清理未完成的目录并允许返回。

核心代码骨架（文件复制和 manifest 写入的关键路径）：

```swift
import UIKit
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
  private let appGroup = "group.com.nuwax.app"
  private let shareId = UUID().uuidString.lowercased()

  override func viewDidLoad() {
    super.viewDidLoad()
    // 渲染加载态；加载完成后显示预览摘要和「保存到女娲伙伴」按钮
    Task { await prepareShare() }
  }

  private func prepareShare() async {
    guard let root = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: appGroup
    ) else {
      showError("App Group 不可用，请检查签名配置")
      return
    }
    let shareDir = root.appendingPathComponent("ShareInbox/\(shareId)", isDirectory: true)
    let filesDir = shareDir.appendingPathComponent("files", isDirectory: true)
    // 1. mkdir filesDir
    // 2. 遍历 extensionContext?.inputItems 的 attachments
    // 3. 按 UTI 优先级调用文本 / URL / 文件加载，并写入 ShareManifest
    // 4. 展示预览；点「保存到女娲伙伴」时再写 manifest.json 并显示成功态
  }

  private func copyFile(from provider: NSItemProvider,
                        type: UTType,
                        to directory: URL) async throws -> URL {
    try await withCheckedThrowingContinuation { continuation in
      provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { tempURL, error in
        guard let tempURL, error == nil else {
          continuation.resume(throwing: error ?? NSError(domain: "Share", code: 1))
          return
        }
        // ★ tempURL 只在回调期间有效，必须在此处同步复制
        let ext = tempURL.pathExtension.isEmpty ? (type.preferredFilenameExtension ?? "dat") : tempURL.pathExtension
        let destination = directory.appendingPathComponent("\(UUID().uuidString.lowercased()).\(ext)")
        do {
          try FileManager.default.copyItem(at: tempURL, to: destination)
          continuation.resume(returning: destination)
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
  }
}
```

`ShareManifest` 与第 2.1 节的统一 manifest 保持一致：

```swift
struct ShareManifest: Encodable {
  let schemaVersion: Int = 1
  let id: String
  let createdAt: Int64
  let items: [ShareItem]
}

struct ShareItem: Encodable {
  let kind: String          // text | url | image | video | audio | file
  let text: String?
  let url: String?
  let fileName: String?
  let mime: String?
  let size: Int64?
  let localPath: String?    // 相对 shareDir，如 "files/xxx.jpg"
}
```

- `localPath` 只保存相对路径，不能保存 App Group 的绝对路径；主 App 读取时再做路径校验和复制。
- 原始文件名来自来源 App 时不可信，落盘前清洗路径分隔符、控制字符并截断过长名称；落盘文件名使用 UUID。
- 图片 / 视频 / 文件大小在扩展内先计算，超过限制时在 UI 提示并拒绝该条目，避免扩展被大文件拖死。
- 不要在扩展里上传网络、解码大图、转码视频或访问主 App 普通沙盒；扩展只负责收件箱。

#### 4.2.5 主 App 桥接与 UTS 接口

##### 4.2.5.1 Swift 桥接（`ShareInboxBridge.swift`）

主 App 不能直接访问扩展的临时状态，只从 App Group 读取。建议提供以下静态方法：

```swift
@objc(ShareInboxBridge)
public final class ShareInboxBridge: NSObject {
  private static let appGroup = "group.com.nuwax.app"
  private static let inboxName = "ShareInbox"

  /// 返回待处理分享的 JSON 字符串（数组），文件已复制到主 App cache 可通过 uni.uploadFile 上传
  @objc public static func listPendingShares() -> String {
    guard let container = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: appGroup
    ) else { return "[]" }
    // 1. 遍历 container/ShareInbox/<id>/manifest.json
    // 2. 校验 schemaVersion、路径只能落在 files/ 下，拒绝 .. 和绝对路径
    // 3. 复制 files/* 到 caches/incoming-share/<id>/files/
    // 4. 把返回 JSON 中的 localPath 改写为主 App cache 的绝对路径
    // 5. 按 createdAt 升序返回；损坏目录跳过并记录诊断日志
    return "[]"
  }

  /// 发送完成或用户放弃后清理；deleteFiles=false 可只标记消费
  @objc public static func finishShare(_ id: String, deleteFiles: Bool) {
    // 删除 App Group/ShareInbox/<id> 和 caches/incoming-share/<id>
  }

  /// App 启动时清理超过 7 天的残留，避免异常退出留下垃圾
  @objc public static func cleanupStaleShares() {
    // 按目录创建时间清理 ShareInbox 和 caches/incoming-share 下的过期目录
  }
}
```

实现注意：

- `FileManager.default.containerURL(forSecurityApplicationGroupIdentifier:)` 返回 `nil` 时，不能退回普通沙盒路径；应返回空数组并输出明确诊断日志（通常表示主 App 描述文件或签名 entitlements 缺少 App Group）。
- 复制文件到 cache 后再把绝对路径交给 JS，避免 `uni.uploadFile`、预览组件访问 App Group 外部路径时出现兼容问题；保留原文件直到 `finishShare` 调用后再一起清理。
- 方法使用串行队列保护，避免 `App.onShow` 和页面进入同时扫描目录产生竞态；同一 `id` 返回给 JS 后由 JS 去重。
- 诊断日志不要打印正文、文件名完整内容或文件内容，只记录 `id`、条目数、错误码。

##### 4.2.5.2 UTS 接口（`index.uts`）

```uts
export function listPendingShares(): string {
  return ShareInboxBridge.listPendingShares();
}

export function finishShare(id: string, deleteFiles: boolean): void {
  ShareInboxBridge.finishShare(id, deleteFiles: deleteFiles);
}

export function cleanupStaleShares(): void {
  ShareInboxBridge.cleanupStaleShares();
}
```

- 返回 JSON 字符串而不是复杂 Swift 对象，便于跨 UTS / Android / Harmony 复用同一套 JS 解析逻辑。
- `finishShare` 调用成功后可清除 JS 侧的活跃 `shareId`；如果 Swift 侧删除失败，保留收件箱并记录日志，下次启动会再次清理。
- iOS 端 `config.json` 只声明 `app-ios` 平台；Android / Harmony 的 `index.uts` 提供同名接口，业务侧不需要按平台写不同调用代码。

##### 4.2.5.3 App 侧消费并跳转 `im-forward`

`utils/share/incomingShare.uts` 在 iOS 上的处理流程与 Android / Harmony 相同：

1. App 启动或回到前台，隐私政策已同意后调用 `listPendingShares()`；解析 JSON，过滤空条目、非法路径和不支持的版本。
2. 若未登录：挂起 pending share，走现有登录流程；登录成功后重新触发消费。
3. 若已登录且 tab-shell 根页面就绪：
   - 取最早一条 pending share（其余保留在队列）；
   - 构造 `ImForwardSession`：`mode = "incoming_share"`、`shareId`、`shareBody`、`incomingAttachments`（`localPath` 已是 cache 绝对路径）；
   - 写入 `imForwardSession` 模块级暂存；
   - `uni.navigateTo({ url: "/subpackages/pages/im-forward/im-forward" })`。
4. `im-forward` 页面顶部展示分享摘要和附件预览，用户选人并发送；发送成功、部分失败重试或用户放弃时，由页面调用 `finishShare(shareId, true)`。
5. `App.uvue onShow` 触发消费时要防止重复：用 `shareId` 去重；如果当前页面已经在 `im-forward`，新分享入队并提示，不直接覆盖正在编辑的留言。
6. 冷启动时机：iOS 用户从分享扩展回到主 App 时，`onShow` 可能在 tab-shell 未完全就绪前触发；沿用扫码登录已有的「根页面就绪后消费 pending 动作」机制，不要在 `App.onLaunch` 直接跳转。

#### 4.2.6 编译、签名与打包流程

##### 4.2.6.1 准备描述文件与签名

开发与发布描述文件均已经在：

```text
nativeResources/ios/NuwaxShareDevelopment.mobileprovision
nativeResources/ios/NuwaxShareDistribution.mobileprovision
```

开发调试使用 Development 描述文件，在当前开发机上确认它已安装到 Xcode 的 Provisioning Profiles 目录（manual signing 构建需要）：

```bash
uuid=$(security cms -D -i nativeResources/ios/NuwaxShareDevelopment.mobileprovision | plutil -extract UUID raw -)
mkdir -p "$HOME/Library/MobileDevice/Provisioning Profiles"
cp nativeResources/ios/NuwaxShareDevelopment.mobileprovision \
  "$HOME/Library/MobileDevice/Provisioning Profiles/$uuid.mobileprovision"
```

正式发行时同样需要把 `NuwaxShareDistribution.mobileprovision` 安装到构建机 Xcode 的 Provisioning Profiles 目录，并确保钥匙串中有对应的 Apple Distribution 证书和私钥：

```bash
uuid=$(security cms -D -i nativeResources/ios/NuwaxShareDistribution.mobileprovision | plutil -extract UUID raw -)
cp nativeResources/ios/NuwaxShareDistribution.mobileprovision \
  "$HOME/Library/MobileDevice/Provisioning Profiles/$uuid.mobileprovision"
```

签名前检查（两份都要确认 App Groups；同时确认签名类型）：

```bash
# Development：必须包含 group.com.nuwax.app，get-task-allow=true
security cms -D -i nativeResources/ios/NuwaxShareDevelopment.mobileprovision \
  | plutil -p - | grep -A3 'com.apple.security.application-groups'

# Distribution：必须包含 group.com.nuwax.app，get-task-allow=false，无 ProvisionedDevices
security cms -D -i nativeResources/ios/NuwaxShareDistribution.mobileprovision \
  | plutil -p - | grep -A3 -E 'com.apple.security.application-groups|get-task-allow'
```

- 主 App 的 `com.nuwax.app` 开发描述文件和正式发行描述文件都必须包含 `group.com.nuwax.app`；`NuwaxShareDevelopment.mobileprovision` 当前包含 5 台登记设备，测试设备不在列表时安装会失败，需要在 Apple Developer 重新勾选设备并下载。
- 当前证书 / Team 必须与对应描述文件内嵌的证书匹配：开发包用 Apple Development 证书 + `NuwaxShareDevelopment.mobileprovision`；正式包用 Apple Distribution 证书 + `NuwaxShareDistribution.mobileprovision`，不能混用。
- `NuwaxShareDistribution.mobileprovision` 是 App Store 发行描述文件（无开发设备、`get-task-allow=false`、含 `beta-reports-active`）；如果后续需要 Ad Hoc / 企业分发，要另行生成对应描述文件。正式包不能复用 `NuwaxShareDevelopment.mobileprovision`。

##### 4.2.6.2 生成并导出开发 `.appex`

参考 `scripts/ios-broadcast/generate.rb` 新建 `scripts/ios-share/generate.rb`，由它生成导出用的 `NuwaxShare.xcodeproj`（含 `NuwaxShareHost` 和 `NuwaxShare` 两个 target），并同步：

- 从 `manifest.json` 读取 `versionName` / `versionCode` 写入 `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION`；
- 写入 `NuwaxShare-Info.plist`、`NuwaxShare.entitlements`、`NuwaxShareHost.entitlements`；
- 使用 `PRODUCT_BUNDLE_IDENTIFIER=com.nuwax.app.share`、`CODE_SIGN_STYLE=Manual`、`PROVISIONING_PROFILE_SPECIFIER=NuwaxShareDevelopment`；
- 把 `native/ios-share/` 下 Swift 源文件加入 target，Host target 嵌入扩展 target。

示例命令（需 Xcode、Ruby Bundler 和已安装对应描述文件）：

```bash
export BUNDLE_GEMFILE="$PWD/scripts/ios-broadcast/Gemfile"
bundle install
bundle exec ruby scripts/ios-share/generate.rb \
  --bundle-id com.nuwax.app \
  --app-group group.com.nuwax.app \
  --team 89GQ2RJVW7 \
  --host-profile '主 App 开发描述文件 Name' \
  --extension-profile 'NuwaxShareDevelopment' \
  --output out/ios-share

xcodebuild -project out/ios-share/NuwaxShare.xcodeproj \
  -scheme NuwaxShareHost \
  -configuration Debug \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -derivedDataPath out/ios-share-derived \
  build
```

预期产物：

```text
out/ios-share-derived/Build/Products/Debug-iphoneos/NuwaxShareHost.app/PlugIns/NuwaxShare.appex
```

验证产物：

```bash
APPEX="out/ios-share-derived/Build/Products/Debug-iphoneos/NuwaxShareHost.app/PlugIns/NuwaxShare.appex"
codesign --verify --deep --strict "$APPEX"
codesign -d --entitlements :- "$APPEX"
plutil -p "$APPEX/Info.plist" | grep -E 'CFBundleIdentifier|CFBundleVersion|NSExtension'
```

`NuwaxShare.appex` 必须同时满足：Bundle ID 为 `com.nuwax.app.share`、`NSExtensionPointIdentifier` 为 `com.apple.share-services`、版本与 `manifest.json` 一致、签名 entitlements 含 `group.com.nuwax.app`。

##### 4.2.6.3 接入本地 tester / 自定义基座（`make ios-tester` / `package-ios.sh`）

仓库当前 `scripts/packaging/ios/package-ios.sh` 只在构建后调用 `embed-ios-broadcast.py` 嵌入广播扩展，不会自动处理新的分享扩展。需要新增 `scripts/packaging/ios/embed-ios-share.py`，并在 `package-ios.sh` 的以下分支中、`embed-ios-broadcast.py` 之后调用：

- `NUWAX_IOS_FORMAL=1`（App Store / 正式包）
- `NUWAX_IOS_STANDALONE=1` 或 `NUWAX_IOS_QA_PROJECT`（tester / 自定义测试包）

嵌入脚本职责：

1. 定位已签名的 `NuwaxShare.appex`（默认从 `out/ios-share-derived/.../NuwaxShare.appex` 或 `NUWAX_IOS_SHARE_APPEX` 环境变量读取）；
2. 校验 Host App 的签名 entitlements 含 `group.com.nuwax.app`，扩展的 Bundle ID、版本、App Group、Team、描述文件有效期、设备覆盖、签名证书与 Host 一致；
3. 复制到 `UniAppX.app/PlugIns/NuwaxShare.appex`，用 Host 原签名身份重签 Host，执行 `codesign --verify --deep --strict`；
4. 在 `scripts/ios-share/check_package.py --ipa` 中增加对最终 IPA 的检查：存在 `PlugIns/NuwaxShare.appex`、扩展是 Share Extension、版本与主 App 一致、主 App 与扩展 entitlements 都包含 App Group。

如果团队更倾向于把扩展源码直接加入 `scripts/packaging/ios/prepare-ios.py` 的 xcodegen 目标（类似当前 `VoiceNoteLiveActivity` 的做法），也可以把 `native/ios-share` 作为原生 target 编进本地 Host；但 HBuilderX 云打包仍然必须使用预先编译签名好的 `.appex` + `ios-extension.json`，所以建议统一走 `generate.rb` 导出 `.appex` 的路径，减少两套构建结果不一致。

##### 4.2.6.4 接入 HBuilderX 云打包 / 云自定义基座

参考现有 `scripts/ios-broadcast/prepare_cloud.py` / `scripts/voice-note/prepare-live-activity-cloud.py` 新增 `scripts/ios-share/prepare_cloud.py`，做以下动作：

1. 校验传入的 `.appex`：Bundle ID、可执行文件、版本号与 `manifest.json` 一致、`codesign --verify --strict` 通过；
2. 按模式校验描述文件：
   - `development`：`application-identifier` 为 `89GQ2RJVW7.com.nuwax.app.share`、`get-task-allow=true`、有开发设备、未过期、`com.apple.security.application-groups` 包含 `group.com.nuwax.app`；
   - `distribution`：`application-identifier` 同前、`get-task-allow=false`、无 `ProvisionedDevices`（App Store 发行描述文件，复用 `validate_profile(app_store=True)` 规则）、未过期、`com.apple.security.application-groups` 包含 `group.com.nuwax.app`；
   - 同时校验 `.appex` 的签名 entitlements 包含同一 App Group，签名身份与所选描述文件匹配；
3. 将 `.appex` 复制到 `uni_modules/nuwax-share-target/utssdk/app-ios/Plugins/NuwaxShare.appex`；
4. 确认对应描述文件在位，并在 `nativeResources/ios/ios-extension.json` 中写入 / 校验 `NuwaxShare.appex` 节点：开发包 `profile` 指向 `NuwaxShareDevelopment.mobileprovision`，正式包指向 `NuwaxShareDistribution.mobileprovision`；
5. 运行 `python3 scripts/ios-share/check_package.py` 检查云打包输入是否齐全。

**推荐直接使用一条命令**（内部会自动用 `xcodegen` + `xcodebuild` 单独编译 Share Extension、签名、复制 `.appex` 到插件目录并切换 `ios-extension.json` 的 profile）：

```bash
# 开发环境：Debug + NuwaxShareDevelopment.mobileprovision
pnpm share:ios:cloud:dev

# 正式环境：Release + NuwaxShareDistribution.mobileprovision
pnpm share:ios:cloud:dist

# 清理已 stage 的 appex 与构建目录
pnpm share:ios:cloud:clean

# 校验当前 stage 配置（默认 development；正式环境加 -- --mode distribution）
pnpm share:ios:check
```

也可以手动传入已导出的 `.appex`：

```bash
python3 scripts/ios-share/prepare_cloud.py \
  --mode development \
  --appex out/ios-share-build/build/Debug-iphoneos/NuwaxShare.appex \
  --profile nativeResources/ios/NuwaxShareDevelopment.mobileprovision
python3 scripts/ios-share/check_package.py --mode development
```

正式发布示例：

```bash
python3 scripts/ios-share/prepare_cloud.py \
  --mode distribution \
  --appex out/ios-share-build/build/Release-iphoneos/NuwaxShare.appex \
  --profile nativeResources/ios/NuwaxShareDistribution.mobileprovision
python3 scripts/ios-share/check_package.py --mode distribution
```

之后在 HBuilderX 重新打 **云自定义基座 / 正式包**：开发包主 App 选择包含 `group.com.nuwax.app` 的开发描述文件和开发证书；正式包选择同样包含该 App Group 的主 App 发行描述文件和 Apple Distribution 证书。DCloud 会按 `ios-extension.json` 把 `NuwaxShare.appex` 和对应描述文件嵌入主包。只重新运行旧基座或只更新页面资源不会让分享扩展出现。

发行版注意：

- 正式 `.appex` 使用 `Release` 配置和 Apple Distribution 证书签名，`ios-extension.json` 的 `profile` 指向已在仓库的 `NuwaxShareDistribution.mobileprovision`；开发描述文件不能用于 App Store 包；
- `NuwaxShareDistribution.mobileprovision` 当前到期时间为 `2027-08-06`；续期后直接替换同名文件并重新校验 / 打包，不要提交到 Git；
- `manifest.json` 每次升版本都要重新生成或 retag 扩展，`prepare_cloud.py` 在版本不一致时直接失败并提示，不要手改 `.appex` 内的 `Info.plist`；正式包还应在打包后执行 IPA 审计，确认 `PlugIns/NuwaxShare.appex`、主 App 与扩展的 App Group、签名证书和描述文件均正确。

##### 4.2.6.5 iOS 调试与验收

- **分享面板不出现女娲伙伴**：检查扩展 target 的 `Info.plist` activation rule、`.appex` 是否真的在 `PlugIns/`、主 App 描述文件是否包含扩展对应的 App ID / 设备 UDID、是否需要卸载旧 App 后重装；在 Console.app 过滤扩展进程日志查看启动错误。
- **出现但点开报错 / 读不到内容**：检查 `FileManager.containerURL(forSecurityApplicationGroupIdentifier:)` 是否为 `nil`；用 `codesign -d --entitlements :-` 回看主 App 和扩展签名 entitlements 是否都含 `group.com.nuwax.app`，再核对描述文件的 App Groups 和 Team。
- **保存后打开 App 没有进入 `im-forward`**：检查 App 是否在 `onShow` 调用了消费逻辑、隐私政策 / 登录门禁是否提前拦截、tab-shell 是否 ready、`incomingShare.uts` 是否解析到有效 manifest、`ImForwardSession` 是否在 `navigateTo` 前写入；检查 App Group 中是否仍有 `ShareInbox/<id>/manifest.json`。
- **文件发送失败**：确认 Swift 桥接已把文件复制到主 App cache 路径、文件存在且大小未超限、`im-forward` 调用了 `finishShare` 的时机是在发送后而非发送前。
- **扩展内存 / 超时**：用大视频和 9 张原图验证；若扩展被系统终止，降低单文件限制或提示用户压缩 / 减少文件数量，不要在扩展内加入图片解码或网络上传。
- 验收时同时覆盖微信、飞书、Safari、系统相册 / 文件四种来源，以及冷启动、后台回前台、未登录、未同意隐私政策、取消保存、部分文件超限等状态。

##### 4.2.6.6 推荐开发顺序

1. 新增 `native/ios-share/` Swift 源码和 `scripts/ios-share/generate.rb`；使用已放入的 `nativeResources/ios/NuwaxShareDevelopment.mobileprovision` 签名导出第一个 `NuwaxShare.appex`，确认 `codesign -d --entitlements :-` 包含 `group.com.nuwax.app`。
2. 新增 `uni_modules/nuwax-share-target` iOS 插件：`package.json`、`utssdk/app-ios/config.json`、`index.uts`、`ShareInboxBridge.swift`、`UTS.entitlements`；先用手工放入 App Group 的测试 manifest 验证 JS 能读取并返回路径。
3. 实现业务侧 `utils/share/incomingShare.uts`、`App.uvue` 消费时机、`ImForwardSession` 扩展和 `im-forward` 的摘要 / 附件展示与发送逻辑；确认打开 App 后能直接进入 `im-forward`。
4. 新增 `scripts/ios-share/prepare_cloud.py` / `check_package.py`，补 `.gitignore` 和 `nativeResources/ios/ios-extension.json` 节点；重新打云自定义基座 / 本地 tester 包。
5. 在已登记开发设备上验证分享面板、保存收件箱、打开 App 自动进入 `im-forward`、选人发送和清理流程；再使用 `NuwaxShareDistribution.mobileprovision` + Apple Distribution 证书导出 Release `.appex`，完成正式包审计。

#### 4.2.7 方案 B 可选增强（非公开 API，仅供参考）

仅在产品和项目明确接受审核风险时评估：

- 扩展保存完成后，尝试通过遍历响应链找到 `UIApplication` 并调用 `openURL:options:completionHandler:` 打开 `nuwax://open`（现有 scheme `nuwax` 已注册；数据仍走 App Group，URL 只用于唤起主 App）；
- 打开失败或系统版本禁止时，自动回落方案 A 的提示流程；
- 需要独立开关、单独测试不同 iOS 版本，并在 App Store 审核说明中评估风险；不能承诺所有版本可用，也不能作为一期必达验收。

---

### 4.3 HarmonyOS NEXT

#### 4.3.1 达到的交互

用户在鸿蒙系统分享面板点击「女娲伙伴」→ 系统通过 `ohos.want.action.sendData` 唤起 `EntryAbility` → 接收层复制内容到应用收件箱 → App 就绪后直接进入 `subpackages/pages/im-forward/im-forward` 选人页。冷启动（`onCreate`）和后台 / 前台再次接收（`onNewWant`）都要支持。

#### 4.3.2 两种接入方式

| 方式 | 说明 | 建议 |
| --- | --- | --- |
| `UIAbility` 接收 | 在现有 `EntryAbility` 的 `skills` 中声明 `sendData`，直接拉起主 App | **一期采用**，复用现有主 Ability 和 `im-forward` 页面 |
| `ShareExtensionAbility`（`type: "share"`） | 在系统分享面板内展示原生分享详情页，可先预览再打开 App | 二期可选；需要额外 ArkTS 扩展 Ability 和 ArkUI 页面，不能直接复用 Vue 的 `im-forward` 页面 |

#### 4.3.3 配置与代码步骤

**步骤 1：在 `EntryAbility` 增加分享 skill**

在 `harmony-configs/entry/src/main/module.json5` 的 `EntryAbility.skills` 中保留现有 `action.system.home`、`ohos.want.action.viewData`（`nuwax://open`）和 `action.ohos.push.listener`，增加：

```json5
{
  "actions": ["ohos.want.action.sendData"],
  "uris": [
    { "scheme": "file", "utd": "general.text", "maxFileSupported": 1 },
    { "scheme": "file", "utd": "general.hyperlink", "maxFileSupported": 1 },
    { "scheme": "file", "utd": "general.image", "maxFileSupported": 9 },
    { "scheme": "file", "utd": "general.video", "maxFileSupported": 1 },
    { "scheme": "file", "utd": "general.audio", "maxFileSupported": 1 },
    { "scheme": "file", "utd": "general.file", "maxFileSupported": 10 }
  ]
}
```

说明：

- `actions` 必须是 `ohos.want.action.sendData`，否则不会出现在系统分享目标中。
- 每个 UTD 都要配置，`maxFileSupported` 默认 0 表示不支持该类型；`general.image` 覆盖常见图片子类型，`general.file` 覆盖普通文件。
- `scheme` 是官方示例中的预留字段（写 `file` 即可），实际匹配依赖 `utd`，不要写成 `type`。
- `EntryAbility` 已有 `exported: true`，不需要额外权限；分享 URI 的系统临时读权限要在接收阶段立即复制到沙箱。

**步骤 2：实现鸿蒙收件桥接**

`uni_modules/nuwax-share-target/utssdk/app-harmony/ShareInboxBridge.ets` 使用 `@kit.ShareKit`：

```ts
import { common } from '@kit.AbilityKit';
import type { Want } from '@kit.AbilityKit';
import { systemShare } from '@kit.ShareKit';

export async function captureShareWant(context: common.UIAbilityContext, want: Want): Promise<void> {
  try {
    const data: systemShare.SharedData = await systemShare.getSharedData(want);
    const records = data.getRecords();
    // 遍历 records：
    // - record.content / record.utd：文本、链接
    // - record.uri / record.utd：图片、视频、文件临时 URI
    // 立即复制到 context.filesDir/share-inbox/<uuid>/files/ 并原子写 manifest.json
  } catch (error) {
    // 记录错误并忽略，不阻塞 App 启动
  }
}
```

要点：

- 在 `onCreate` / `onNewWant` 收到 want 后立即开始复制；临时 URI 不能等到用户点发送时才读。
- `getSharedData` 和文件复制是异步的，**JS 进入 App 后可能要等复制完成**：桥接层需要维护「本次分享状态」（空 / 导入中 / 完成 / 失败），`incomingShare.uts` 读取时等待完成或返回可监听状态，避免 JS 首次 `onShow` 时 manifest 还没写完而漏掉分享。
- 用 `fs.openSync(uri, fs.OpenMode.READ_ONLY)` / `fs.copyFileSync` 或流式复制，处理大小限制、空文件、无权限异常。
- 收件箱格式三端一致；UTS `index.uts` 读取 `filesDir/share-inbox` 返回给业务层。
- 按官方限制，分享描述数据总量和条目数有上限；正常内容不会触发，但仍要限制数量。

**步骤 3：在生成的 `EntryAbility` 中注入 onCreate / onNewWant**

uni-app x 的 `EntryAbility` 由 HBuilderX / 构建流程生成，不能长期手改生成目录。参考现有 `scripts/prepare-voip-harmony.mjs` 在构建前注入 VoIP hook 的方式，新建 `scripts/prepare-harmony-share.mjs` 或扩展现有脚本：

1. 读取构建产物中的 `EntryAbility.ets`；
2. 在 `onCreate(want, launchParam)` 中调用 `captureShareWant(this.context, want)`，保留原有 `super` 和 VoIP / 推送逻辑；
3. 在已有或新增的 `onNewWant(want, launchParam)` 中同样调用；
4. 复制 `ShareInboxBridge.ets` 到 entry 源码目录并保证 import 路径正确；
5. 注入必须幂等；重复执行不能重复插桩，注入失败应让构建失败。

**构建链路注意**：通过 HBuilderX 图形界面直接打鸿蒙包时不会自动执行仓库的 Node 准备脚本。需要把分享准备步骤接入实际构建入口（例如 `scripts/hx-cli.sh`、`voip:harmony:assemble` 同类 CLI 流程），并在打包前检查生成后的 `EntryAbility.ets` 已包含分享 hook、`module.json5` 已包含 `sendData` skill。否则会出现「分享面板有图标，但点进来收不到内容」的问题。

#### 4.3.4 验收限制

- 用 API 20（当前 `targetSdkVersion: 6.0.0(20)`）真机测试冷启动和后台 / 前台 `onNewWant`。
- 若鸿蒙版微信 / 飞书没有通过 Share Kit 暴露系统分享入口，应用不会出现在它们的分享面板；需在真实安装的微信 / 飞书版本上做阶段 0 验证。
- 先用 `general.text` / `general.hyperlink` / `general.image` / `general.video` / `general.file` 验证；若来源发送细分 UTD 导致不显示，再按真机日志补充精确 UTD。

---

## 5. 实施步骤与里程碑

| 阶段 | 工作内容 | 交付物 | 粗估 |
| --- | --- | --- | --- |
| 0. 真机预研与 iOS 方案确认 | 验证目标版本微信 / 飞书是否有「更多 / 系统分享」入口及覆盖的内容类型；确认 iOS 采用方案 A / B / C；`NuwaxShareDevelopment.mobileprovision` 和 `NuwaxShareDistribution.mobileprovision` 已确认包含 App Group，核对主 App 开发 / 发行描述文件均包含 App Group | 平台支持矩阵 + iOS 方案决策 + 可用的开发 / 发布共享收件箱描述文件 | 2～4 人日 |
| 1. 共享协议与 `im-forward` 改造 | 定义统一 manifest 和限制；实现 `incomingShare.uts`；扩展 `ImForwardSession` 与 `im-forward` 展示分享内容、附件上传发送、失败重试与清理；先用 mock 收件箱在三端联调 | JS 链路可在三端联调，mock 数据可直接进入 `im-forward` 并发送 | 5～7 人日 |
| 2. Android 接收层 | 新建 `nuwax-share-target` Android 插件、透明 `ShareTargetActivity`、URI 复制、拉起主 App、合并清单、打基座真机验证 | Android 自定义基座 / APK + 验收记录 | 3～5 人日 |
| 3. HarmonyOS 接收层 | `module.json5` skill 配置；ArkTS 收件桥接；EntryAbility `onCreate` / `onNewWant` 注入；处理异步导入等待；接入构建入口 | Harmony 包 + 验收记录 | 4～6 人日 |
| 4. iOS 接收层 | 按选定方案实现 Share Extension、App Group 收件箱、主 App 桥接；完成扩展编译签名、描述文件、`ios-extension.json`、云打包和本地 tester 嵌入 / 校验 | iOS 自定义基座 / IPA + 验收记录 | 方案 A：5～8 人日；方案 B：+1～2 人日并单独评审风险；方案 C：另评估原生选人 / 发送成本 |
| 5. 三端联调与发布准备 | 全场景测试、失败重试、清理、隐私 / 登录门禁、打包校验、审核说明 | 测试报告、发布包、回滚说明 | 4～6 人日 |

Android / Harmony / iOS 原生部分可并行，整体建议按 **3～5 周** 评估。建议先完成阶段 0 和 iOS 方案决策，再投入 iOS 完整工程。

---

## 6. 测试与验收清单

### 6.1 必测场景

| 场景 | Android | iOS（方案 A） | HarmonyOS |
| --- | --- | --- | --- |
| 分享面板出现「女娲伙伴」 | 文本 / 图片 / 文件 | 文本 / 图片 / 文件 | 文本 / 图片 / 文件 |
| 点图标后直接唤起 App 并进入 `im-forward` | 必须 | 打开 App 后直接进入；不能自动唤起 | 必须 |
| 冷启动进入 `im-forward` | 必须 | 打开 App 时消费 | 必须（`onCreate`） |
| 后台 / 前台再次接收 | 必须 | 回前台消费 | 必须（`onNewWant`） |
| 未同意隐私政策 | 保留不展示，同意后继续 | 保留不展示，同意后继续 | 保留不展示，同意后继续 |
| 未登录 | 保留并跳登录，登录后进入 `im-forward` | 保留并跳登录，登录后进入 | 保留并跳登录，登录后进入 |
| 多张图片（最多 9 张） | 必须 | 必须（注意扩展内存） | 必须 |
| 视频 / 大文件 | 限内成功、超限提示 | 限内成功、超限提示 | 限内成功、超限提示 |
| 文本 + 图片混合 | 保留文本和图片 | 保留文本和图片 | 保留文本和图片 |
| 取消 / 从 `im-forward` 返回 | 二次确认后清理 | 清理未完成临时目录 / 放弃清理 | 二次确认后清理 |
| 重复点击 / 快速连续分享 | 去重，不重复弹页 | 去重，不重复弹页 | 去重，不重复弹页 |
| 发送失败重试 | 幂等键防重复，保留内容 | 同左 | 同左 |
| 多目标发送 | 每个目标收到且不重复 | 同左 | 同左 |

### 6.2 来源 App 验证矩阵

至少在真实版本上逐个验证并记录版本号：

- 微信：聊天文本、网页链接、单图、多图、文件；
- 飞书：消息文本、文档链接、单图、多图、文件；
- 系统浏览器 / Safari：网页链接；
- 系统相册 / 文件管理：图片、视频、PDF。

如果某来源 App 某类内容没有系统分享入口，记录为来源 App 入口限制，不用「功能失败」掩盖，也不能在客户端绕过。

### 6.3 打包验收

- Android：`aapt2 dump xmltree` 确认合并清单存在 `ShareTargetActivity` 和 intent-filter；安装重新生成的自定义基座 / 正式包验证。
- iOS：解压 IPA 检查 `PlugIns/NuwaxShare.appex`、扩展 `Info.plist`、主 App 与扩展签名 entitlements 包含 App Group；`codesign --verify` 通过；真机安装后分享面板出现扩展并验证方案 A / B 选定行为。
- HarmonyOS：检查打包后的 `module.json5` 存在 `sendData` skill 和 UTD 配置；检查生成后的 `EntryAbility.ets` 有 `onCreate` / `onNewWant` hook；真机冷 / 温启动验证。
- 三端都验证从旧版本升级安装，确认不会重复消费或遗留旧收件箱。

---

## 7. 风险与应对

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| iOS Share Extension 不能通过公开 API 自动打开主 App | 无法做到和 Android / Harmony 一样的点图标直达 `im-forward` | 明确选择方案 A / B / C；一期推荐 A，B 单独评审审核与版本风险，C 作为类微信交互另行评估 |
| 微信 / 飞书不暴露某类内容的系统分享入口 | 部分入口不可见 | 阶段 0 真机矩阵；按来源版本记录；不承诺所有内容类型都有入口 |
| iOS 扩展内存 / 执行时间有限、大视频复制慢 | 扩展被终止或保存失败 | 流式复制、大小限制、单条超时、进度 / 失败提示；不在扩展内上传或转码 |
| iOS 扩展签名 / 版本漂移 / 云打包忽略扩展 | 包内没有分享入口 | `ios-extension.json` + 描述文件 + 版本校验脚本；每次发版审计 IPA；统一管理广播 / Live Activity / 分享扩展 |
| Android 临时 URI 权限过期 | 文件打不开或上传失败 | 接收 Activity 存活期间立即复制到私有收件箱；处理 `SecurityException` 和空流 |
| Harmony 构建入口未执行 EntryAbility 注入 | skill 存在但收不到 want | 注入脚本接入实际构建入口；打包前检查生成源码；处理异步复制完成通知 |
| Harmony 第三方应用不走 `sendData` / UTD 不匹配 | 分享面板不出现或收不到 | 真机预研；覆盖官方示例 UTD；根据真机日志补充精确类型 |
| 外部分享入口被恶意调用 / 超大文件 / 异常文件名 | 崩溃、存储占满、路径穿越 | 导出组件白名单校验、数量和大小上限、随机落盘名、原子写 manifest、定期清理 |
| 隐私 / 登录状态与冷启动时序冲突 | 首启弹隐私或登录页时丢分享 | 沿用现有隐私门禁和 tab-shell 待处理动作机制；收件箱保留到消费或放弃后再删 |
| 多目标 / 重试导致重复发送 | 用户收到重复消息 | 每个目标 + 条目使用稳定 `clientMsgId`；保留已上传结果；复用幂等键 |

---

## 8. 需要产品 / 项目确认的事项

1. **iOS 方案选择**：
   - 接受方案 A：打开 App 后直接进入 `im-forward`，但用户需要手动从分享扩展回到 / 打开女娲伙伴；
   - 或选择方案 B：接受非公开 API 打开主 App 的审核和系统版本风险，失败回落 A；
   - 或选择方案 C：在扩展内原生做选人 / 发送，类似微信，但不用 `im-forward` 页面。
2. 确认分享入口文案和时区 / 多语言（现有 App 有 i18n，新增页面文案需补齐）。
3. 确认文件数量、单文件大小、总大小、文本长度上限。
4. iOS 扩展开发描述文件 `NuwaxShareDevelopment.mobileprovision` 和正式发布描述文件 `NuwaxShareDistribution.mobileprovision` 均已确认包含 `group.com.nuwax.app`；继续确认主 App 对应的开发 / 发行描述文件也包含该 App Group，并准备扩展 `.appex` 所需的开发 / 发行证书和打包机器（如另需 Ad Hoc 分发，再单独生成描述文件）。
5. 准备 Android、iOS、HarmonyOS NEXT 真机及目标微信 / 飞书版本做阶段 0 验证。

---

## 9. 平台补充检查清单（实现前逐项确认）

以下是对照现有文档补充的缺口清单。未特别说明时，均为实现阶段需要补齐的工程项，不影响「无需微信 / 飞书开放平台 AppID」的结论（见 1.4）。

### 9.1 Android 补充项

- [ ] **禁止用 Service / BroadcastReceiver 作为分享入口**：分享目标必须是带 `intent-filter` 的导出 Activity；在透明 Activity 仍存活时启动 `MainActivity`，不要延后到后台任务再启动，规避 Android 10+ 后台启动 Activity 限制。可参考现有 `MeetingReturnActivity` 的 `appTasks.moveToFront()` 做法。
- [ ] **App 已在前台时的消费通道**：正常从系统分享面板切回 App 会触发 `onShow`；若 App 正处于前台（分屏 / 悬浮窗等），`onShow` 可能不触发。需要一个原生到 JS 的事件（或在前台定时检查收件箱）作为兜底，确保不会漏掉分享。
- [ ] **收件箱排除系统备份**：`filesDir/share-inbox` 属于用户分享的临时内容，应按现有 Android 备份配置排除出 Auto Backup / Data Extraction Rules（或消费后立即删除），避免分享文件被系统备份到云端。
- [ ] **不需要为分享目标增加包可见性 / 权限**：只查询本 App 的启动 Intent，不需要 `<queries>` 查询微信包名，也不要申请 `QUERY_ALL_PACKAGES`、存储或相册权限；`content://` 临时授权已足够读取。
- [ ] **实际 Intent 抓取与 MIME 校准**：阶段 0 在微信 / 飞书不同版本上记录实际 `action`、`type`、`EXTRA_TEXT`、`EXTRA_STREAM`、`ClipData`、MIME；如果文件类型使用未覆盖的 MIME，再补 `intent-filter`。可先用 ADB 验证文本入口：

  ```bash
  adb shell am start -a android.intent.action.SEND -t text/plain \
    --es android.intent.extra.TEXT "女娲伙伴分享测试" \
    -n com.nuwax.app/com.nuwax.share.ShareTargetActivity
  ```

- [ ] **Android 版本与构建检查**：`android:exported="true"` 在 Android 12+ 必须显式声明；确认插件 `package.json` 的 `app-android: "y"`、`config.json` 与现有插件一致；合并清单用 `aapt2 dump xmltree` 核对；正式包与调试包分别验证签名包安装和分享目标。
- [ ] **大文件 / 进程被杀**：复制在 IO 线程执行，显示导入进度；复制完成前不 `finish()`；未写完的目录在 App 启动清理时删除；确认复制内容不会被 `onTrimMemory` / 配置变化重复触发。
- [ ] **文件格式与展示名**：确认微信可能下发的 HEIC / WebP / 无扩展名文件在主 App 上传与预览链路的兼容性（不支持时在主 App 侧转码，不在分享 Activity 里转码）；清洗来源文件名，落盘用随机名。

### 9.2 HarmonyOS 补充项

- [ ] **区分普通启动与分享启动**：`EntryAbility.onCreate` / `onNewWant` 会同时收到桌面启动的 `Want` 和分享 `Want`；先判断 `want.action === 'ohos.want.action.sendData'`（或存在分享参数）后再调用 `systemShare.getSharedData(want)`，避免普通启动报错或误消费旧数据。
- [ ] **`getSharedData` 为空时的兜底排查**：部分系统版本可能通过 `want.parameters['ability.params.stream']` 携带 URI；记录实际 `want.action`、`parameters`、`utd`、URI scheme（不记录正文），根据真机结果补充兜底，不要只依赖单一参数路径。
- [ ] **复制过程串行化与异步等待**：连续快速分享时多个 `onCreate` / `onNewWant` 可能并发进入，桥接层需要串行队列和分享状态（导入中 / 完成 / 失败）；JS 消费前等待当前复制完成，避免读到半个 manifest。
- [ ] **确认 `EntryAbility` 启动模式**：检查生成后的 `module.json5` 中 `EntryAbility.launchType` 与现有 HBuilderX 配置；后台再次分享能否触发 `onNewWant` 依赖单实例 / 复用 Ability 的行为，真机覆盖冷启动、后台、前台三种状态。
- [ ] **构建入口与源码注入**：确认团队实际鸿蒙出包方式（`voip:harmony:assemble` 一类的 CLI 构建，还是 HBuilderX 图形界面）。必须保证 `scripts/prepare-harmony-share.mjs`（或扩展的 `prepare-voip-harmony.mjs`）在编译 EntryAbility 之前执行；明确 `ShareInboxBridge.ets` 的复制位置 / import 路径（参考现有 `@uni_modules/nuwax-voip` 写法），并检查与现有 VoIP `onCreate` / `onNewWant` hook 的注入顺序和幂等性。
- [ ] **UTD 清单真机校准**：先用 `general.text` / `general.hyperlink` / `general.image` / `general.video` / `general.file` 调试；如果某来源分享后不出现女娲伙伴，检查对方实际使用的 UTD（包括 `general.plain-text` 等细分类型）并补充。不要写 `type` 代替 `utd`，也不要漏 `maxFileSupported`。
- [ ] **版本与权限确认**：当前 `targetSdkVersion` / `compatibleSdkVersion` 为 `6.0.0(20)`，测试机需满足对应 HarmonyOS 版本；不需要新增 `requestPermissions`；正常 AGC 签名 / 上架流程即可，Share Kit 目标接入不申请额外受限权限。
- [ ] **日志与调试**：用 `hdc shell hilog` 过滤分享桥接日志，确认 `Want` 参数、复制的文件数量和异常码；真机需要分别验证冷启动、后台 `onNewWant`、前台再次分享和未登录 / 未同意隐私政策。

### 9.3 iOS 补充项

- [ ] **不需要微信开放平台 AppID / SDK**：分享目标由系统 Share Extension 机制提供，不调用微信 SDK；不需要新增相机 / 相册 / 麦克风等隐私说明（分享扩展通过 `NSItemProvider` 读取用户主动分享的内容）。只有后续改为扩展内直接访问 PhotoKit 或新增其他能力时才补对应 `NSUsageDescription`。
- [ ] **主 App 与扩展的 App Group 签名链路**：开发 / 发布描述文件已就绪；还需核对主 App 在**云打包**（插件 `UTS.entitlements` 合并）与**本地 tester / 正式包**（`prepare-ios.py` 的 `STANDALONE` / `FORMAL` 分支）两条路径的签名 entitlements 都包含 `group.com.nuwax.app`。特别注意 `scripts/packaging/ios/package-ios.sh` 的非 standalone 本地基座分支目前也不调用广播嵌入脚本；如果 `make base-ios-device` 也要带分享扩展，需要把 `embed-ios-share.py` 接入该分支（或确认只通过云自定义基座 / tester / 正式包分发）。
- [ ] **扩展激活规则与内容识别边界**：`NSExtensionActivationRule` 字典要覆盖文本、URL、图片、视频、文件；若真机发现某些文件类型（例如特殊 UTI / `public.data`）无法触发扩展，评估用 `NSExtensionActivationRule` 的 `SUBQUERY` 谓词放宽匹配，同时保持扩展内白名单校验。`NSItemProvider` 需处理 `UIImage` / 内存 `Data` 作为非文件 URL 的兜底，并避免同一 provider 同时匹配 `public.url` 与 `public.plain-text` 造成重复条目。
- [ ] **扩展取消、超时与内存**：`Task` 取消、用户点取消、预览页关闭时删除未保存目录；对单条读取设置超时；不要将大文件整体载入内存；用 9 张原图 / 大视频做扩展内存和耗时测试；超过限制时在扩展 UI 明确提示并允许跳过该条目。
- [ ] **App Group 原子性与文件保护**：manifest 原子写入；文件只写 App Group 私有容器，不写共享公共目录；消费时复制到主 App cache 再上传；发送成功 / 用户放弃才删除。可补充 App 启动时清理过期目录的隐藏路径。
- [ ] **可选的用户提示增强**：方案 A 下用户保存后回到微信，不会自动切回女娲伙伴；可在扩展页保持清晰的「已保存，请打开女娲伙伴」提示。若产品需要更强提醒，可评估在获得通知权限后由主 App / 扩展发本地通知，但该交互需要单独评估，不作为一期必选。
- [ ] **构建脚本与配置补齐**：`scripts/ios-share/` 目前只是方案设计，需要落地 `generate.rb`、`prepare_cloud.py`、`check_package.py`；`nativeResources/ios/ios-extension.json` 当前尚未添加 `NuwaxShare.appex` 节点；`.gitignore` 需加 `/uni_modules/nuwax-share-target/utssdk/app-ios/Plugins/`；`package-ios.sh` 需在正式 / tester 分支接入 `embed-ios-share.py`。每次升级 App 版本要重新导出匹配版本的 `.appex`。
- [ ] **Xcode 签名与发行资料**：当前开发 profile UUID 为 `1d8c273a-a2ee-46fa-82b2-7aef3c16c508`，发布 profile UUID 为 `81854294-277d-42cb-ba27-381857816861`（重新生成后会变化，不要写死）；确认构建机钥匙串有匹配的开发 / 发行证书、主 App 对应描述文件也含 App Group，并为 App Store Connect 建立正式 App 记录 / TestFlight 测试流程；正式 `NuwaxShareDistribution.mobileprovision` 到期日 `2027-08-06`，提前续期。
- [ ] **App Store 审核材料**：在审核备注中说明分享扩展仅把用户主动分享的文本 / 图片 / 文件存入 App Group，由主 App 选择会话发送；不自动上传、不自动访问其它 App 数据；如采用方案 B（未公开 `openURL`），另行评估审核风险，不放进默认包。

### 9.4 跨端与后端补充项

- [ ] **上传与消息契约核对**：确认 `/api/file/upload` 在测试 / 生产环境的 Nginx / 网关 / OSS 单文件及请求体大小限制、允许的 MIME（含 HEIC / WebP / Office 文件）；确认 `apiImSendTextMsg`、`apiImSendMediaMsg`、`apiImSendRichTextMsg` 对文件 / 图片 / 视频组合的现有约束（当前 `rich_text` 主要覆盖图片 / 视频附件，普通文件走 `file` 消息），据此确定最终大小和数量上限。
- [ ] **隐私政策与商店披露**：如分享内容会上传到服务端并存储到会话记录，更新隐私政策 / 个人信息处理说明，明确「系统分享内容仅用于用户主动选择的转发」；检查 App Store 隐私标签、华为 / 安卓应用市场隐私合规说明是否需要补充；确认收件箱临时文件有清理策略（建议 7 天 + 发送 / 放弃立即删除）。
- [ ] **多语言与 UI 文案**：`share-inbox` 不再新增页面，但 `im-forward` 的外部分享上下文、附件预览、错误提示、放弃确认等文案需补齐 `constants/i18n-locales`；iOS Share Extension 是独立原生 target，需要单独处理中文 / 英文等本地化（至少 `InfoPlist.strings` / 扩展内字符串表），不能直接使用 uni-app i18n。
- [ ] **统一错误码与产品反馈**：定义文件过大、数量超限、类型不支持、读取失败、未登录、上传失败、部分目标失败等用户提示；避免静默失败或只写日志。
- [ ] **真机版本矩阵**：Android 10～16 主流 ROM（含国产 ROM 分享面板行为差异）、iOS 15～当前版本、HarmonyOS 6.0 / API 20；每个平台至少覆盖微信、飞书、系统浏览器、相册 / 文件管理的最新两个版本，记录系统分享入口是否存在。
- [ ] **可选：链接唤起（与分享目标分开）**：如果产品还要求「在微信聊天 / 网页里点击链接直接打开女娲伙伴并进入分享」，需要另行配置 Universal Links / Android App Links（域名、`apple-app-site-association`、`assetlinks.json`、签名指纹）以及可能的微信开放平台 JS-SDK / 开放标签能力；不要与本需求的系统分享目标混为一谈，当前仓库支付链路已有 `link.nuwax.com` 相关配置可供评估但不应直接复用路径。

---

## 10. 参考

- Apple Developer Forums：*Clarification on Opening Main App from Share Extension and App Store Submission* — <https://developer.apple.com/forums/thread/773342>
- Apple：App Groups entitlement — <https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.application-groups>
- Android：Receiving simple data from other apps — <https://developer.android.com/training/sharing/receive>
- 华为开发者文档：Share Kit 目标应用处理分享内容 — <https://developer.huawei.com/consumer/cn/doc/harmonyOS-guides/share-interface-description>、<https://developer.huawei.com/consumer/cn/doc/harmonyOS-guides/share-sec-panel>
- 华为开发者文档：`systemShare` API — <https://developer.huawei.com/consumer/cn/doc/harmonyOS-references/share-system-share>
- DCloud：UTS 插件介绍（含 iOS Extension 云打包说明）— <https://uniapp.dcloud.net.cn/plugin/uts-plugin.html>
- 本仓库相关实现：
  - `docs/engineering/ios-broadcast-first-setup.md`（iOS `.appex`、App Group、云打包）
  - `docs/engineering/local-packaging-flow.md`
  - `nativeResources/ios/ios-extension.json`
  - `scripts/ios-broadcast/prepare_cloud.py`、`scripts/voice-note/prepare-live-activity-cloud.py`
  - `scripts/prepare-voip-harmony.mjs`、`scripts/voip-native/assemble-harmony.mjs`
  - `App.uvue`、`utils/im/imForwardSession.uts`、`subpackages/pages/im-forward/im-forward.uvue`、`servers/im.uts`、`utils/fileUploader.uts`
