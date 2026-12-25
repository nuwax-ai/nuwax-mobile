# HBuilderX · 三星安全文件夹导致「编译成功后卡死」修复

> 适用：HBuilderX 5.34（2026-12 实测）。HBuilderX 升级后需要重新打补丁，见 [§7](#7-hbuilderx-升级后怎么办)。
> 补丁脚本：[scripts/patch-hx-launcher-secure-folder.mjs](../../scripts/patch-hx-launcher-secure-folder.mjs)

## 1. 现象

在开启「安全文件夹（Secure Folder）」的三星设备上，通过 HBuilderX 运行到 Android：

```text
16:12:00.415 当前工程107个页面，正在编译为android class，此过程耗时较长...
16:12:15.431 项目 nuwax-mobile 编译成功。
16:12:15.472 ready in 105100ms.
```

之后**再无任何输出，界面卡死**，手机停留在桌面。

关键：控制台停在 `ready` 之后，容易误判为「编译坏了 / 死循环」，实际编译已经成功，卡在 launcher 的**启动链**上。

## 2. 根因

三星安全文件夹基于 Knox，在系统里是独立多用户空间（`user 150`）。它会带来两个连锁问题：

### 2.1 `pm list packages` 抛 SecurityException

`adb shell pm list packages <pkg>`（不带 `--user`）会报：

```text
Exception occurred while executing 'list':
java.lang.SecurityException: Shell does not have permission to access user 150
```

实测特性：**stdout 为空字符串、stderr 才有错误、退出码 255**。加 `--user 0` 后退出码 0、正常返回。

### 2.2 HBuilderX 自带的 `--user 0` 兜底是死代码

`plugins/launcher/out/main.js` 的 `isAppExist()`：

```js
let t = await execFileCMD(D, ["-s",udid,"shell","pm","list","packages",pkg], {timeout:5e3,…});
t.includes("Shell does not have permission")
  && (t = await execFileCMD(D, [...,"packages","--user","0",pkg]));   // 永远执行不到
```

而 `execFileCMD` 的实现是：

```js
execFile(e, t, {encoding:"binary", ...n}, (e, t, n) => {
  t && i(N(t));        // stdout 非空才 resolve
  e ? r(e) : i(N(t))   // stdout 为空字符串 + 有 error → reject
});
```

stdout 为空 → 直接 `reject`。`isAppExist()` 没有 `try/catch`，上层 `run()` 也没有，异常冒泡出去 → **整条启动链静默中断**，所以那句 `--user 0` 兜底永远看不到自己想要的字符串。

### 2.3 附带后果

因为检测失败，HX 不会安装基座、不会 push www 资源，设备上表现为：

- `pm list packages --user 0` 里没有 `com.nuwax.app` / `io.dcloud.*`
- `/sdcard/Android/data/` 下没有 `com.nuwax.app` 目录
- 前台仍是桌面 `com.sec.android.app.launcher`

## 3. 快速诊断

```bash
ADB=/Applications/HBuilderX.app/Contents/HBuilderX/plugins/launcher-tools/tools/adbs/adb

# ① 有没有安全文件夹（user 150）
$ADB -s <serial> shell pm list users
#   命中：UserInfo{150:Secure Folder:10021030} running

# ② 不带 --user 是否失败（应看到 SecurityException，退出码 255）
$ADB -s <serial> shell pm list packages com.nuwax.app; echo "exit=$?"

# ③ 带 --user 0 是否正常
$ADB -s <serial> shell pm list packages --user 0 com.nuwax.app; echo "exit=$?"

# ④ 基座是否真的没装
$ADB -s <serial> shell "pm list packages --user 0 | grep -E 'nuwax|dcloud'"
```

## 4. 方案 A：关闭安全文件夹（最简单）

手机：设置 → 安全与隐私 → 安全文件夹 → 关闭 / 删除。

关掉后 HX 的 `pm list packages` 恢复正常，会自动安装基座（`unpackage/debug/android_debug.apk`，约 52MB），首次较慢属正常。

适合不依赖安全文件夹的设备。需要保留安全文件夹时用方案 B。

## 5. 方案 B：给 launcher 插件打补丁

等价于 Android Studio 里 Run Configuration → Install Flags 填 `--user 0`。HBuilderX 没有这个配置项，只能改插件代码。

```bash
cd nuwax-mobile

# 查看当前状态（是否已打、HX 版本、已有备份）
node scripts/patch-hx-launcher-secure-folder.mjs

# 打补丁
node scripts/patch-hx-launcher-secure-folder.mjs --apply

# 若实测发现「安装基座」也被 user 150 拦，再补 install 这条
node scripts/patch-hx-launcher-secure-folder.mjs --apply --with-install

# 回滚到最近一次备份
node scripts/patch-hx-launcher-secure-folder.mjs --revert
```

脚本行为：

- 目标文件 `$HX_APP/Contents/HBuilderX/plugins/launcher/out/main.js`（`HX_APP` 默认 `/Applications/HBuilderX.app`）
- 匹配串必须**恰好命中 1 次**，否则报错退出，不改文件
- 修改前备份为 `main.js.bak-hx<版本>-<时间戳>`（同目录）
- 改完用 `node --check` 校验，失败自动回滚
- 幂等：已打过补丁时重复执行不会重复修改

### 5.1 手动改法（脚本失效时）

`main.js` 里搜 `shell","pm","list","packages"`，把 `isAppExist()` 中的第一处：

```js
["-s",this.m_Mobile.udid,"shell","pm","list","packages",this.m_App.getPackageName()]
```

改为：

```js
["-s",this.m_Mobile.udid,"shell","pm","list","packages","--user","0",this.m_App.getPackageName()]
```

注意同函数里还有一条**已经带 `--user 0`** 的兜底调用，不要改错（带 `--user` 的那条无需再动）。

## 6. 验证与生效

1. **完全退出 HBuilderX（⌘Q）并重启**——插件是 node 进程在启动时加载的，不重启不生效。
2. 重新运行到 Android。预期 `ready in ...` 之后继续打印「正在安装基座…」，不再静默卡死。
3. 若安装阶段报错，控制台会输出 adb 的原始错误（`installBase()` 有 `try/catch` 会打印）。是 user 150 相关时，用 `--apply --with-install` 补 install 命令。

## 7. HBuilderX 升级后怎么办

插件目录随 HBuilderX 升级整体覆盖，补丁会丢失，症状复发（编译成功后静默卡死）。

升级后执行：

```bash
node scripts/patch-hx-launcher-secure-folder.mjs        # 会显示「未打」
node scripts/patch-hx-launcher-secure-folder.mjs --apply
```

若脚本报「匹配 0 次 / 多次」，说明 DCloud 改了实现，需按 [§5.1](#51-手动改法脚本失效时) 手动定位新位置，并同步更新脚本中的匹配串。

## 8. 已知的另一个 launcher 补丁

同名文件里还可能存在另一个历史补丁，与本问题无关但同样会被升级覆盖：

- **「未检测到应用资源」修复**：把 `getZipEntriesFile(t,"manifest.json")` 改成 `getZipEntriesFile(t,"www/manifest.json")`，避免基座 APK 内 `offline-h5-manifest.json` 覆盖真 manifest 导致 appid 读成 null。
- 2026-12 核查：HX 5.34 下该补丁**已不存在**（升级冲掉且未重新打）。若再次遇到「未检测到应用资源」/ 资源被推到 `apps/null`，先查这里。

## 9. 相关文档

- [HBuilderX 构建与调试](hbuilderx-build-and-debug.md)的「Android 调试（HBuilderX CLI）」段
- [本地离线自定义基座维护](./local-custom-base-maintenance.md)
- [自定义基座 S3 分发](./custom-base-distribution-s3.md)
