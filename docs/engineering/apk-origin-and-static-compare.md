# APK 来源识别与静态对比

拿到两个 Android 包，要回答「各是什么、从哪来、差在哪、能不能互相覆盖安装」时，不装机也能得出大部分结论：解包看清单、签名、dex 和资源即可。本文先给出判断来源的指纹和对比步骤，再记录 2026-12-28 的一次完整对比：v1.5.0+154 正式包与同一天 HBuilderX 云打包的包。文末另附 12-29 对 Build 155 与 157 的一次快速对比，后加的 2.5、3.2、3.3 三节都以它为例，文中称作「12-29 那次」。

全文结论都来自静态分析，没有装机运行。涉及「某个功能在包里能不能用」的判断，以真机验证为准。

相关手册：[本地打包](local-packaging-flow.md) · [APK 发布](android-apk-distribution-s3.md) · [分支与包](branch-packaging.md)

## 1. 结论：v1.5.0+154 正式包与 12-28 云打包包

| 项目 | `APK.apk` | `__UNI__8BF05E4_1228204630.apk` |
| --- | --- | --- |
| 来源 | Gitea 流水线打的 v1.5.0+154，离线打包 | HBuilderX 5.34 云打包 |
| 出包时间 | 12-28 22:22–22:29（运行 #17） | 12-28 20:46（文件名里的时间） |
| 打包机器 | Gitea 打包机 | pujing 的 Mac |
| 代码基线 | `b69d614c5`（12-28 22:11） | `1b28fbf79`（12-28 20:27） |
| versionCode | 154 | 150 |
| 大小 | 63,002,143 字节 | 62,628,602 字节 |
| 签名方案 | 仅 v2（apksigner） | v2 + v3（AGP 8.12.0） |
| 启动入口 | `com.nuwax.app.MainActivity` | `io.dcloud.uniapp.UniAppActivity` |

两个文件的 SHA-256：

- `APK.apk`：`110fb2e6a81559344690bfb81d863abb307c5ca70bf8016680194d0afab6a386`
- `__UNI__8BF05E4_1228204630.apk`：`7a1a7d77fbd62c874ed67f7f0f3f1f6b9ba29fbb4e8b4cf1bdbf49d1caab9660`

两边相同的地方：包名 `com.nuwax.app`、versionName 1.5.0、minSdk 26 / targetSdk 32 / compileSdk 36、只有 arm64-v8a、应用名「女娲伙伴」、不可调试、编译器 5.34，以及同一张正式证书（CN=Nuwax，证书 SHA-256 `6f159e98…b9e38`，RSA 4096）。53 项权限逐条相同。

结论有四条：

- 云打包包的代码比正式包少 9 个提交（第 4 节）。
- 运行时、原生库、自定义插件和离线 H5 的网页代码相同（第 5.1 节）。
- 其余差别都在打包层：离线打包多带一批原生模块和清单项，云打包多带几个兼容库（第 5.2、5.3 节）。
- 两者同包名同证书，是同一个应用；versionCode 低的那个装不进已装高版本的手机（第 6 节）。

下文把两个包简称「正式包」和「云打包包」。

## 2. 判断一个包从哪来

### 2.1 指纹

下表由这一对包总结。换 HBuilderX 版本或打包脚本后，先用一对已知来源的包核对再用。

| 指纹 | 离线打包（`scripts/packaging/android`） | HBuilderX 云打包 |
| --- | --- | --- |
| 启动 Activity | `com.nuwax.app.MainActivity` | `io.dcloud.uniapp.UniAppActivity` |
| meta-data `dcloud_appkey` | 有 | 没有 |
| `assets/uni-app-x/hxversion.data` | 没有 | 有，记 HBuilderX 版本 |
| `www/manifest.json` | 完整，带 `distribute.modules` 和 `version.code` | 精简（这次只有 273 字节），带 `adid`、`channel`，没有 `distribute` |
| 启动图 | `nuwax_splash_*` 资源 | `drawable/uniappx_splashscreen` |
| 桌面图标 | 自适应图标 `mipmap/ic_launcher` | 普通 PNG `mipmap/icon` |
| 签名 | apksigner，只有 v2 | AGP，v2 + v3，带 `META-INF/NUWAX-RE.SF` |
| 深链 scheme | `nuwax`、`nuwaxapp` | `nuwax` |
| 自定义 UTS 插件的方法名后缀 | `$uts_<模块>_release` | `$<模块>_release` |
| 通话推送 | 清单里有 `nuwax.voip.uniPush` 和 vivo 的两个接收器 | 没有 |

### 2.2 versionCode 从哪来

- Gitea 工作流（`.gitea/workflows/mobile.yml`）用表单里填的 Build 号覆盖 `manifest.json` 的 `versionCode`。仓库里的 `manifest.json` 写的是 150，正式包的 154 来自表单。
- 云打包直接用 `manifest.json` 的值。
- 包内有三个地方记着这个值：清单的 `android:versionCode`、`www/manifest.json` 的 `version.code`、dex 里 `UniAppConfig` 的字符串。

### 2.3 打包机器

`assets/apps/__UNI__8BF05E4/www/static/app/offline-h5/app-bundle.js` 里的 `VITE_ROOT_DIR` 是打离线 H5 包那台机器上的源码目录。这次两个包分别是 `/Users/nuwax/nuwax-mobile-ci/android/source`（Gitea 打包机）和 `/Users/pujing/Desktop/code/nuwax-mobile`。

### 2.4 代码基线

包里带有离线 H5 清单时，先用 2.5 的源码指纹，一次就能定到提交。下面的标记法用在指纹对不上的时候，或用来交叉验证。

做法是逐个提交取新增和删除的函数名、字符串字面量，到 dex 的方法表和字符串表里查。uni-app x 的安卓包里，业务顶层函数都编在 `uni.UNI8BF05E4.IndexKt`，页面和组件是 `Gen<路径驼峰>`；样式类名、接口字段名这类字面量原样留在 dex 的字符串表里。

- 函数名可能被 R8 内联或改名，字符串字面量更稳，两种一起查。
- 找到「只在其中一个包里」的标记，就得到两个包各自的基线。
- 两种标记都没有时不能下结论。

### 2.5 用离线 H5 源码指纹定基线

包里的 `assets/apps/__UNI__8BF05E4/www/static/app/offline-h5/offline-h5-resources.json` 记着 `sourceFingerprint`，是打离线 H5 之前对本仓库源码算的指纹（`scripts/offline-h5/package-files.mjs` 的 `sourceSnapshot`）。离线 H5 不是外部项目，是本仓库源码按 H5 平台编出的一个子集，和 dex 出自同一份源码，所以这个指纹代表整个包的代码。对候选提交逐个复算，对上就是基线，不需要 build.json，也不用上打包机。

复算的规则：

- 目录树按名字排序后深度优先遍历，目录和文件混在一起排，目录名不带斜杠。
- 任何一层里的 `.git`、`node_modules`、`unpackage`、`.hbuilderx`、`.diag`、`.local-signing`、`local-signing` 跳过；顶层的 `out` 和 `.claude` 跳过；`static/app/` 下全部跳过；符号链接跳过。
- 只收扩展名是 `uts`、`uvue`、`vue`、`js`、`mjs`、`css`、`scss`、`html` 的文件，外加根目录的 `pages.json`、`manifest.json`、`package.json`。`tests`、`docs`、`scripts` 里的同类文件也算。
- 每个文件记「相对路径 + 内容的 SHA-256」，指纹是这份列表紧凑 JSON 的 SHA-256。

Gitea 流水线出的包要多改一处。`scripts/packaging/mobile_ci.py` 在打包期间把 `manifest.json` 的 `versionName`、`versionCode` 改成表单值并重新序列化，打完还原，所以要把 `manifest.json` 那一项换成改写后的哈希。云打包和本地打的包没有这一步。

下面这段脚本直接读 git 树，不检出工作区。最后两个参数填包里的 versionName 和 versionCode，只有 Gitea 包需要。

```bash
python3 -I fingerprint.py <仓库路径> <提交> 1.5.0 157
```

```python
#!/usr/bin/env python3
"""复算离线 H5 的源码指纹：fingerprint.py <仓库> <提交> [<版本> <Build 号>]
后两个参数只在包由 Gitea 流水线出的时候给。"""
import hashlib
import json
import re
import subprocess
import sys

SKIP = {'.git', 'node_modules', 'unpackage', '.hbuilderx', '.diag', '.local-signing', 'local-signing'}
EXT = re.compile(r'\.(uts|uvue|vue|js|mjs|css|scss|html)$')
ROOT_FILES = {'pages.json', 'manifest.json', 'package.json'}
repo, commit = sys.argv[1], sys.argv[2]


def git(*args, data=None):
    return subprocess.run(['git', '-C', repo, *args], input=data, check=True, capture_output=True).stdout


tree = {}
for record in git('ls-tree', '-r', '-z', commit).split(b'\0'):
    if not record:
        continue
    meta, path = record.decode().split('\t', 1)
    mode, _kind, oid = meta.split()
    parts = path.split('/')
    if (mode == '120000' or parts[0] in ('out', '.claude') or path.startswith('static/app/')
            or any(part in SKIP for part in parts[:-1])):
        continue
    node = tree
    for part in parts[:-1]:
        node = node.setdefault(part, {})
    node[parts[-1]] = oid

entries = []


def walk(node, prefix):
    for name in sorted(node, key=lambda text: text.encode('utf-16-be')):
        if isinstance(node[name], dict):
            walk(node[name], prefix + name + '/')
        elif EXT.search(name) or (not prefix and name in ROOT_FILES):
            entries.append([prefix + name, node[name]])


walk(tree, '')
blobs = git('cat-file', '--batch', data=('\n'.join(oid for _, oid in entries) + '\n').encode())
pos = 0
for entry in entries:
    end = blobs.index(b'\n', pos)
    size = int(blobs[pos:end].split()[-1])
    entry[1] = hashlib.sha256(blobs[end + 1:end + 1 + size]).hexdigest()
    pos = end + 2 + size

if len(sys.argv) > 3:
    data = json.loads(git('show', commit + ':manifest.json'))
    data.update(versionName=sys.argv[3], versionCode=sys.argv[4])
    text = json.dumps(data, ensure_ascii=False, indent='\t') + '\n'
    for entry in entries:
        if entry[0] == 'manifest.json':
            entry[1] = hashlib.sha256(text.encode()).hexdigest()

payload = json.dumps(entries, ensure_ascii=False, separators=(',', ':'))
print(len(entries), hashlib.sha256(payload.encode()).hexdigest())
```

读结果时注意三点：

- 换提交或换 Build 号，指纹都会变。所以它能区分「同一提交的不同 Build」和「相邻的两个提交」，前提是版本号和 Build 号填对。
- 对不上时，查打包时源码目录里有没有构建期生成的文件混进来。`package-files.mjs` 的规则以后若改，要按新规则算。
- 同一文件里的 `sourceEntry`（web 入口的文件名，带内容哈希）和 `resourceVersion` 是另外两个较弱的指纹，可以辅助判断。

12-29 那次用它确认了两个基线：`ba65f7f96` 加 Build 155 得 `801cfc80d45e…`，`61f21a58a` 加 Build 157 得 `7ab88615d4bb…`，都与包内记录一致（附二）。

## 3. 对比步骤

需要 Android Build-Tools（`apksigner`、`aapt2`、`dexdump`、`zipalign`）、`apkanalyzer` 和 JDK。下面是 macOS 上用 Homebrew 装的命令行工具的写法，JDK 用 Android Studio 自带的：

```bash
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export PATH="$JAVA_HOME/bin:$PATH"
BT=/opt/homebrew/share/android-commandlinetools/build-tools/35.0.0
```

按顺序做五步。APK 当作不可信输入：解到新的空目录，自己写的脚本放在别的目录。

1. **身份**：包名、版本、versionCode、签名方案、证书摘要。

   ```bash
   "$BT/apksigner" verify --verbose --print-certs -v a.apk
   apkanalyzer apk summary a.apk
   apkanalyzer manifest print a.apk > a-manifest.xml
   "$BT/zipalign" -c -P 16 -v 4 a.apk
   ```

2. **清单**：把 `apkanalyzer manifest print` 的输出按元素比较，不要直接看文本 diff。权限顺序两边不同，逐项对比才能看出 53 项完全一致。要比的是权限、四大组件、meta-data、`queries`。

3. **包内文件**：按「条目名 + 大小 + CRC」把 zip 条目分成相同、仅一方有、内容不同三类。这三项读 zip 的中央目录就有，不必解压；后面几步要用的 dex、清单和资源再单独取出。要整包解压时带上 `-o`：`res` 的条目名经过混淆，有 80 组只差大小写（如 `res/2W.xml` 和 `res/2w.xml`），在 macOS 上不加 `-o` 会逐个询问是否覆盖。这不是 APK 里有重复条目。

   ```bash
   unzip -q -o a.apk -d a
   ```

4. **dex**：`dexdump -d` 逐方法比较（见 3.1）。输出很大，用管道边读边处理，不要整个写进文件。只隔几个提交的两个包，用 3.2 的快速核对即可。

5. **代码基线**：先用 2.5 的源码指纹，再用 2.4 的标记法交叉验证。离线 H5 的 `app-bundle.js` 单独比，先按行再按 token，并把差异分成作用域 ID、文件名哈希和其它三类。

### 3.1 dex 逐方法对比的归一化

直接比较反汇编文本会得到成千上万个假差异。去掉下面这些噪声之后，没被改动提交碰过的源文件对应的类才全部归为相同：

- 指令里方括号中的索引，即方法、字段、字符串在 dex 里的序号。
- `const-string/jumbo` 和 `const-string` 的区别。
- 自定义插件的方法名后缀：`$uts_<模块>_release` 和 `$<模块>_release`。
- R8 的 lambda 编号：`$$ExternalSyntheticLambdaN`、`$r8$lambda$…`、`lambda$…$N`。它按出现顺序编号，一处增减，后面全部顺延。
- 跳转目标和 try/catch 的地址范围。它们随代码长度和字符串索引整体平移，只比相对位置。
- `switch` 载荷地址、`source_file_idx`、`nop // spacer`。

归一化后仍有差异的方法，按源文件归类再看。这次剩下的差异都能对上具体提交，例如聊天页 `getStyles0` 里的 `#f3f5fe` 和 `#e5e6eb`、`UniAppConfig` 里的 `"154"` 和 `"150"`。

### 3.2 不做逐方法归一化时的快速核对

两个包出自同一条流水线、相隔不久时，直接读 dex 的字符串表和方法表就能回答「哪些源文件变了」。

- **字符串集合差**：按内容做集合差，不受索引重排影响。噪声只有两类，滤掉即可：R8 的 lambda 命名（`lambda$…$N`、`$inlined$…`、`$$ExternalSyntheticLambdaN`）和 Kotlin 的 `SMAP` 源码映射（行号跟着改动平移）。12-29 那次两边各有约 7,000 条差异，滤完剩不到 200 条可读字符串，逐条都能对上提交，如 `pages/message/message-body-detail`、`HOME_BRANDING_CACHE`、`im.push.cid.retry`。
- **方法集合差**：按「类名 + 方法名 + 原型」比较，先把 lambda 编号归一。`class_def` 的 `source_file_idx` 记着每个类对应的 Kotlin 文件名，`Gen…` 开头的页面和组件类按它归类，就能对回 `im-meeting-room.kt`、`login-form.kt` 这样的源文件。
- **不要逐字节比较方法的字节码**。12-29 那次有 8,213 个业务类被判成「字节码有变化」，其中 8,016 个没有任何方法的增删，只是字节不同，多数是索引重排，没法据此定位改动。

要回答「某个提交进没进这个包」，按提交核对：对区间里的每个非合并提交，取 diff 里新增和删除的字符串字面量，以及只出现在新增行里的标识符，到两个包的字符串集合里查，分成「只在后一个包」「只在前一个包」「都有」「都没有」。看两头：

- 区间里的提交应带着「只在后一个包有」的标记。12-29 那次 `7fb67fc59`（消息全文页）有 19 个，`39acd2567`（未读和推送诊断）有 27 个。查不到的提交是只对鸿蒙生效、纯逻辑改动或只动了测试的，要另找依据。
- 基线之后的提交不应出现。拿它们做反例：12-29 那次取了 157 之后的 4 个提交，一个标记都没有。

取标记时只看产品源码的 diff。`unpackage/dist` 里的 web 构建产物带着别的提交的字符串：12-29 那次一个只动了 web 产物的提交因此带着 56 个标记，另一个登录修复显示出的标记也都是别的功能的字符串。

自己解析 dex 时有三处容易写错：

- `class_data_item` 里虚方法列表的 `method_idx_diff` 从 0 重新开始，不能接在直接方法后面累加。
- `encoded_catch_handler` 的 catch-all 只有一个 uleb128 的地址，不是「数量加地址列表」。
- 字符串表里有第三方 SDK 内嵌的二进制串，含换行和空字节，落盘要逐条编码，不能一行一条。

### 3.3 判断提交对安卓包是否生效

两个包的提交区间里，标题写「鸿蒙」的提交不能按标题筛：有的是跨端的，有的只是顺带改了几行安卓也会编译的代码。分三步判断：

1. 把每个提交的增删行按所在的条件编译块归类（`#ifdef`、`#ifndef` 到 `#endif`，模板、脚本、样式里都有）。整文件只属于某一端的看路径：`uni_modules/*/utssdk/app-harmony`、`static/app-harmony`、`harmony-configs`、`*.ets` 只进鸿蒙包；`utssdk/app-ios`、`Info.plist` 只进 iOS 包。
2. 不进安装包的先排除：`tests/`、`docs/`、`scripts/`、`uniCloud/`（云函数在服务端）、`unpackage/dist`（web 构建产物）。
3. 归到「安卓会编译」的还要读 diff。12-29 那次有三种情况：
   - 确实跨端。`82914f0dc`（共享期间保持亮屏）在同一个函数里分了 `APP-ANDROID || APP-IOS` 和 `APP-HARMONY` 两段。
   - 安卓上行为不变。`fc752dad0` 给 `shouldPullHistoryFromTop` 加的参数，默认值就是原来的行为；`62fe2eadd` 的 `v-show="!harmonyShareFullscreen"` 在安卓上恒为显示。
   - 被调的函数在安卓上是空实现。`215db23b4` 在共用代码里挪动了 `requestSoftKeyboardForFocusedEditor()` 的调用位置，而这个函数的函数体整个在 `#ifdef APP-HARMONY` 里。

写脚本做第一步时，平台名不能在 `-` 处截断。`APP-HARMONY` 被截成 `APP`，鸿蒙专属的代码块就会被算成安卓也编译。改完脚本挑一个已知的鸿蒙专属块回放一遍。

12-29 那次的 47 个非合并提交里，26 个对安卓生效，14 个只对鸿蒙生效，1 个是云函数，其余 6 个没有行为变化或相互抵消（一对修复和撤销、两处类型声明、文案清理、web 产物清理）。

## 4. 云打包包少的提交

云打包包缺 `1b28fbf79..b69d614c5` 之间的 9 个代码提交，都是 12-28 晚上：

| 提交 | 时间 | 作者 | 内容 |
| --- | --- | --- | --- |
| `759eaaa18` | 21:06 | zq010 | 会话内搜索点结果后返回聊天页并定位消息（`im-chat-search`、`chatStackReturn`） |
| `47c5c48de` | 21:07 | dongdada29 | 鸿蒙语音蒙层首帧淡出，聊天进场不闪灰 |
| `d048a05cc` | 21:26 | dongdada29 | 鸿蒙聊天头像命中缓存时直接显示真图 |
| `9f6747fc7` | 21:29 | zq010 | 个人信息页改为微信式布局，发消息与通话入口下移 |
| `3d99e13c1` | 21:40 | dongdada29 | 搜索结果复用消息列表的头像缓存（`im-search`、`message-content`、`listAvatar`） |
| `d10d3321e` | 21:41 | pujing | 我要办的按 `myStatus` 判定完成，补齐日历筛选 |
| `3cf392751` | 21:49 | zq010 | 个人信息页发消息与通话入口的图标文案对齐会话页 |
| `42512226f` | 21:53 | dongdada29 | 聊天首帧优先复用单聊和群成员的本地头像 |
| `10efcec98` | 22:09 | dongdada29 | 鸿蒙下拉预览复用缓存头像，消除透明头像底色闪动 |

判定依据是只在一边出现的标记：

- 只在正式包里：`chatReturnDelta`、`isConvChatPage`（`759eaaa18`）；`chat-voice-mask--animated`（`47c5c48de`）；`ui-profile`、`ui-action-row`（`9f6747fc7`）；`imSearchAvatars`、`conversationAvatarUrl`、`showFirstListAvatar`（`3d99e13c1`）；`resolveTodoListCompleted`、`myStatuses`（`d10d3321e`）；`isLocalAvatarPath`（`10efcec98`）。
- 只在云打包包里：这些提交删掉或改名的，如 `resolveContactRowAvatars`、`message-content` 里的 `iconResolveFallbackIsFailure`。
- 20:27 的 `4c8d564da`（群信息改为成员网格）新增的字面量两边都有，所以云打包包的基线是它所在的合并提交 `1b28fbf79`。

看这张表时要注意三点：

- `47c5c48de`、`d048a05cc`、`10efcec98` 的标题写的是鸿蒙，对安卓包的影响各不相同：`d048a05cc` 的改动在 `#ifndef APP-ANDROID` 里，安卓不编译；`47c5c48de` 在安卓上行为不变（`transitionEnabled` 恒为 true），只是样式里多了 `chat-voice-mask--animated` 这个类；`10efcec98` 在 `utils/im/useAvatarFallback.uts` 新增的 `isLocalAvatarPath` 编进了安卓包。
- `d10d3321e` 的标题是待办和日历，它同时改了两处聊天界面样式：`chat-view-styles/layout.scss` 里聊天头部的底边从 `#e5e6eb` 改成 `#f3f5fe`；`im-group-info.uvue` 去掉头部底边，公告预览改为最多两行。
- 两个包都不含 22:11 之后的提交，到 12-29 00:15 是 `811ccdd6b`、`74fcf4771`、`090750fc0`、`7de3be9b3`。

同一区间的 `c2cc293b1` 只移除 `unpackage/` 下误提交的 H5 构建产物（449 个文件），不影响包内容。

## 5. 差异明细

### 5.1 相同的部分

- `lib/arm64-v8a` 下 22 个 `.so` 逐字节相同，两个包都通过 `zipalign -c -P 16` 检查。
- uni-app x 运行时 `io.dcloud.uniapp`：云打包包的 15,104 个方法里 15,102 个与正式包相同，另有 2 个字节码不同，抽查到的一个只是 try/catch 地址整体平移；正式包多 115 个方法。
- Kotlin 标准库（24,450 个方法）、LiveKit（15,913 个）、okhttp（2,761 个）全部相同。
- `uts.sdk.modules` 下两边共有的 967 个非 lambda 类（11,478 个方法）完全相同，包括 DCloud 公共模块和全部 `nuwax*` 自定义插件。
- `com.nuwax.voip`：除方法名后缀和 `BuildConfig` 里两条字符串的顺序外相同。
- 离线 H5：`app-bundle.js` 是 5,756,401 对 5,756,393 个字符，差异只有几类：80 个作用域 ID、若干文件名哈希（这两类随构建路径变化）、`VITE_ROOT_DIR`、版本号，以及 1 处 XOR 混淆字符串（编码不同，解出来都是 `[]`）。
- 业务代码里的接口地址没有差异。

### 5.2 仅正式包有的

**原生模块。** 云打包带的模块由 `manifest.json` 的 `app-android.distribute.modules` 决定，仓库里现在只声明了定位（system）、扫码和推送。离线打包用的 SDK 工程里各模块都在，所以正式包多出 342 个 UTS 模块类：

| 功能 | 模块（类数） |
| --- | --- |
| 地图与位置 | 腾讯地图 `DCloudUniMapTencent`（112）、`uniMapTencent`（2）、腾讯定位 `DCloudUniLocationTencent`（4）、选择位置 `DCloudUniChooseLocation`（21）、打开位置 `DCloudUniOpenLocation`（14） |
| 支付与登录分享 | 支付 `DCloudUniPayment`（6）、微信支付（6 + 2）、支付宝（3）、商户转账（3）、登录 `DCloudUniOauth`（10）、微信登录（4）、分享 `DCloudUniShare`（7）、微信分享（11） |
| 其它接口 | 后台音频（14 + 4）、通讯录（11 + 1）、生物识别 `DCloudUniAuthentication`（12）、日历（10）、传感器（陀螺仪 11、加速度 11、罗盘 10）、流式 `DCloudUniSse`（7）、拨打电话（5）、安装 APK（5）、`getProvider`（7）、系统权限申请（7 + 3） |
| 自定义插件 | 16 个 `nuwax*` 模块各多一个 `BuildConfig` |

随模块一起多出来的还有支付宝 SDK 和七牛直播推流 SDK `com.qiniu.pili.droid`（333 个类）。微信 OpenSDK 两边都有，来自 `nuwax-android-native-pay` 插件自带的 aar，不算多出来的。dex 多 0.43 MB、`res` 多 0.21 MB（压缩后），主要就是这些多出来的模块。

**清单。**

- 四大组件多 17 个：自定义启动入口；支付宝的 6 个 Activity；微信的 `WXEntryActivity`、`WXPayEntryActivity` 及其两个别名；vivo 通话推送的两个接收器（`VivoVoipPushMessageReceiver`、`VivoVoipCallReceiver`）；androidx 的 `FileProvider`；腾讯定位 Service；后台音频的 Activity 和 Service。
- 深链多一个 `nuwaxapp`（离线工程里 `configure_app.py` 配置的），`queries` 多 7 条（支付宝包名、华为推送等），`uses-feature` 多一条可选的 `android.hardware.telephony`。
- meta-data 多 `dcloud_appkey`、`dcloud_unipush_auto_notification`、`nuwax.voip.uniPush`、`GETUI_APP_ID`（个推 app id 的一个别名）和 vivo 推送的 `app_id`、`api_key`；个推 app id 本身和其它厂商的推送配置两边没有差异。`WX_APPID`、`MEIZUPUSH_APPID`、`MEIZUPUSH_APPKEY`、`GY_APP_ID` 的值是占位符。
- 华为推送 6.12.0.300（base 6.11.0.302），云打包包是 6.11.0.300（base 6.9.0.300）；vivo 推送 SDK 517 对 488。
- 备份规则 `fullBackupContent`、`dataExtractionRules` 指向近乎为空的文件。

### 5.3 仅云打包包有的

- 旧版 ExoPlayer2 `com.google.android.exoplayer2`（多 2,778 个方法）、brotli 解码、`androidx.multidex` 兼容库、Glide 生成的 API（`io.dcloud.privacy.Glide*`）和各推送模块的 `R` 类。
- 清单里多一个接收器，是个推自带的 `com.igexin.sdk.VivoPushMessageReceiver`；`queries` 多一条 `com.google.android.gms`；网络安全配置多一段 `debug-overrides`（包不可调试，这段不生效）。
- `META-INF` 里的 v1 签名文件（`MANIFEST.MF`、`NUWAX-RE.SF`、`NUWAX-RE.RSA`）和两份许可证文本。
- 离线 H5 的清单 `offline-h5-resources.json` 多列了一条 `static/.DS_Store`。包里没有这个文件，`scripts/offline-h5/package-files.mjs` 在构建时也容忍它，不影响运行。

### 5.4 哪些差异有功能影响

**多出来的原生模块没有被安卓业务代码调用。** 逐个核对了调用点和它所在的条件编译：

| 接口 | 调用点 | 安卓包里 |
| --- | --- | --- |
| `uni.requestPayment`、`uni.login`（微信） | `subpackages/utils/paymentUtils.uts` | 在 `#ifdef MP-WEIXIN` 里，不编译；安卓支付走自定义插件 `nuwaxAndroidNativePay`，两个包都有 |
| `uni.getBackgroundAudioManager` | `pages/message/components/chat-view-model/audio-playback.uts` | 在 `#ifdef APP-IOS` 里，不编译 |
| `uni.openLocation`、`uni.makePhoneCall` | 只在 `uni_modules/x-tools/tools/sugar.js` | 业务页面没有引用 |
| 系统权限申请 | 多处 | 用的是 `UTSAndroid.requestSystemPermission`，属于运行时，两个包都有 |
| 流式请求 | `servers/useRequest.uts`、`utils/sseDataProcessor.uts` | 用的是业务自己的类，基于网络模块，两个包相同 |
| `uni.getLocation` | `subpackages/pages/im-location/pick.uvue`、`im-location.uvue` | 会编译；`DCloudUniLocation` 的 185 个方法两个包完全相同 |
| 选位置、分享、通讯录、生物识别、日历、传感器、安装 APK、商户转账、`getProvider` | 业务源码里没有调用点 | — |

**通话推送可能受影响。** 正式包清单里的 vivo 推送配置、两个 vivo 接收器，以及 `dcloud_unipush_auto_notification=false`、`nuwax.voip.uniPush=true` 两个开关，是 `scripts/voip-native/device/configure_unipush.py` 注入到离线工程里的，云打包不经过这个脚本。云打包包在 vivo 手机上的来电推送大概率不通；缺了那两个开关对来电链路有什么影响没有验证。这一条都没有装机验证。

**界面差异**来自第 4 节的提交，主要是个人信息页、搜索结果头像、会话内搜索返回定位、聊天页头部底边颜色。

## 6. 装机关系

- 同包名同证书，系统视为同一个应用：后装的覆盖先装的，数据保留，不会并存。
- versionCode 只能升不能降。云打包包是 150，装不进已装 154 的手机，要先卸载，登录态和本地数据会丢；正式包可以直接覆盖云打包包。
- 云打包包带的是正式包名和正式证书，装上后和正式版分不出来，不要当测试包分发。

## 7. 局限

- 只做静态对比，没有装机运行。「调不到」是按源码的条件编译判断的。
- `res` 条目名经过混淆，同名不同内容的条目多数是错位，没有逐项核对；`resources.arsc` 和 `baseline.prof` 也没有展开比较。
- 指纹表只由这一对包总结，打包脚本或 HBuilderX 版本变化后要重新核对。

## 附一：数据（12-28）

| 项目 | 正式包 | 云打包包 |
| --- | --- | --- |
| zip 条目数 | 2,285 | 2,272 |
| 共有条目中内容相同 | 1,973 | 1,973 |
| 仅一方有的条目 | 54 | 41 |
| 类 / 方法 | 58,189 / 393,257 | 56,911 / 384,267 |
| dex（压缩后） | 25.80 MB | 25.38 MB |
| `lib/arm64-v8a`（压缩后） | 16.72 MB | 16.72 MB |
| `assets/apps`（压缩后） | 15.93 MB | 15.93 MB |
| `res`（压缩后） | 1.53 MB | 1.32 MB |
| `resources.arsc` | 1.37 MB | 1.45 MB |
| `META-INF`（压缩后） | 4.6 KB | 199 KB |

共有条目 2,231 个，其中内容不同的 258 个：7 个 dex、清单、`resources.arsc`、离线 H5 的 3 个文件、232 个 `res` 条目、`baseline.prof` 和华为、网络库的属性文件。

## 附二：Build 155 与 157（12-29）

两个包都是 Gitea 流水线出的 Android 正式包，用来核对 2.5、3.2、3.3 的方法，没有装机。

| 项目 | v1.5.0+155 | v1.5.0+157 |
| --- | --- | --- |
| 出包时间 | 12-29 19:47（运行 #19） | 12-29 23:31（运行 #21） |
| 代码基线 | `ba65f7f96`（19:30 的头） | `61f21a58a`（23:20 的头） |
| 源码树（build.json） | `68a28b49c611…` | `371cb918eb14…` |
| 离线 H5 源码指纹 | `801cfc80d45e…` | `7ab88615d4bb…` |
| 大小 | 63,032,767 字节 | 63,037,855 字节 |

两个文件的 SHA-256：

- v1.5.0+155：`575bfa18cbfaa2f15823acd345e8df043027c40ff53efcde2c593d0ef43fc82d`
- v1.5.0+157：`f72d907761550143bf75a02e56b9e5faa9e2ef8019babdf982e437655c367043`

核对结果：

- 两个包同证书、同 53 项权限，清单只有 `versionCode` 不同。2,285 个条目里 17 个内容不同：7 个 dex、两份清单、四份多语言包、离线 H5 的 2 个文件、2 个基线配置文件。另有 3 个样式文件换了文件名。`lib/` 和 `res/` 全部相同。
- 基线定了两遍：打包机 `build.json` 记的源码树等于这两个提交的树；按 2.5 复算的指纹与包内记录一致。
- 两包之间 61 个提交（47 个非合并），26 个对安卓生效。155 不含 zq010 当天 11:25–18:38 的提交（新消息横幅、会议邀请横幅、消息全文页、共享亮屏等），这是两包差别的主要来源。
- 157 不含基线之后的 4 个提交（`ed798896e`、`3b9ff8fca`、`4f01af9b0`、`7768778ad`），按 3.2 用反例核对过。
- 多语言包删了 397 条文案（繁体 334、335 条），被删的 key 在 157 的产品源码里没有字面引用。离线 H5 的 `app-bundle.js` 小了约 97 KB，来自这批文案：397 个 key 在 155 的 bundle 里都在，157 里一个不剩。
