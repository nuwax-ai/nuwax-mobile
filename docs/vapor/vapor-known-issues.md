# vapor（蒸汽模式）已知问题与处理方案归档

> 2026-08 将 nuwax-mobile 移植到 vapor（HBuilderX 5.23 + uni-app-x SDK@14987-5.23；移植期用 Alpha，2026-08-13 起统一走稳定版 5.23）实战踩坑汇总。**遇到新渲染/编译异常，先按此对号入座。** 配套记忆：`vapor-offline-base-runtime` / `vapor-style-isolation-blocks-global` / `vapor-template-gotchas` / `lime-v4-acquisition-gated` / `vapor-style-bem-methodology`。

---

## A. 打包工具链

### A1. 下错 SDK 包（legacy uni-app vs uni-app x）
- **症状**：`Android-SDK@5.23.xxxxx_xxxxxx.zip` 解压后是 `lib.5plus` / `uniapp-v8`（WebView 运行时），编译 uni-app x 项目失败。
- **根因**：DCloud 有两条 SDK 线，下载页各一个：`Android-SDK@` = 旧版 uni-app/5+；`Android-uni-app-x-SDK@<build>-<ver>` = uni-app x（`app-runtime-release`/`framework-release`）。nuwax 是 uni-app x（827 个 .uvue/.uts），只能用后者。
- **修法**：用 `Android-uni-app-x-SDK@14987-5.23`（与 HBuilderX 5.23 配套；移植期 Alpha，现统一稳定版）。判断口诀：看 `SDK/libs` 运行时 aar 名，不看版本号。
- **排查信号**：包里有 `lib.5plus.base-release.aar` / `uniapp-v8-release.aar` → 下错线。

### A2. vapor 运行时缺失（uts 插件报 uniappxv / fnJS / JVM17）
- **症状**：uts 插件（esp/pay/cmark）`compileReleaseKotlin` 连环报 `Unresolved reference 'uniappxv'` / `'fnJS'` / `Cannot inline bytecode built with JVM target 17`。
- **根因**：vapor 运行时（`io.dcloud.uniappxv.runtime.*` + `fnJS`）**只在 HBuilderX 的 `plugins/uniapp-runextension/libVapor/*.jar`**，离线 SDK 的 `SDK/libs/*.aar` 是旧版（无 uniappxv）。vapor jar 是 JVM17 字节码。
- **修法**（已落地 `scripts/packaging/android/inject_all_uts_modules.py`，commit `2f659fe4`）：`plugin_uses_vapor()` 检测插件引用 uniappxv → 拷 libVapor 四件套进 `uts-{name}/vapor-libs/` + `compileOnly fileTree(vapor-libs)` + 排除 SDK/libs 旧版 `app-runtime/uts-runtime-release.aar`（376 类重叠防 Duplicate）+ 插件 `jvmTarget 17`。
- **排查信号**：编译错含 `uniappxv` / `fnJS` / `JVM target 17`。

### A3. CLI × UI 并发编译缓存竞争
- **症状**：CLI 跑 `make app-resource` 时报错行号对不上文件内容（如 CSS 错报在模板行）、`[plugin:uts] ENOENT`、幽灵 `Method not implemented`。
- **根因**：HBuilderX CLI 与 UI 同时编译争抢 `.uts2js` / `.app-ios` 缓存。
- **修法**：**用户在 UI 调试时别从 CLI 跑编译**；以 UI 编译结果为准。

---

## B. 样式（styleIsolation 2.0）

### B1. 全局样式不进组件（iconfont/工具类/主题丢失）— **最大一类**
- **症状**：iconfont 图标大面积空白、`.h-full/.flex/.flex-1/.relative` 等全局工具类失效、主题色没生效。
- **根因**：vapor styleIsolation 2.0 默认 `isolated`——**组件默认不受外部（全局/页面）同名 css 影响**。官方文档 app-vapor.html「开发注意·css」。
- **修法**（已统一应用，commit `d1486aeb`）：88 个业务组件加 `defineOptions({ styleIsolation: 'app' })`（放开接收全局样式；官方无项目级开关，只能逐组件）。个别组件若还缺「页面级」样式，单独升 `'app-and-page'`。
- **排查信号**：vapor 下"样式/图标/主题没生效" → 看组件是否吃了全局样式 → 是则 defineOptions 或内联。
- **区别**：这是 isolation scope（简单 class 选择器没丢但全局同名 class 不透传），不同于 B2（选择器整条被丢）。

### B2. CSS 选择器被丢（BEM / 伪类）
- **症状**：样式坍塌，部分规则不生效。
- **根因**：vapor styleIsolation 2.0 运行时**只支持简单 class + 分组选择器**；后代 `.a .b`、复合 `.a.b`、伪类 `:last-child`/`:active`/`:focus-within`/`:hover` 整条**静默丢弃**（非警告是真丢）。nuwax 从 ~2745 条降到 176（残差=伪类 + 第三方 uni_modules）。
- **修法**：SCSS 反嵌套为顶层单类（BEM `.parent__child`），通用子类 rename `parent__child` + 同步模板。伪类（`:last-child`/`:active`）需模板 `:class` 状态绑定，`:active`/`:hover` 属可放弃渐进增强。第三方 lime/uni-ai-x 走上游升级。
- **排查**：`make app-resource 2>&1 | grep "Invalid selector"` 看 drops 清单 + 文件:行号。
- **验收**：`grep -c "Invalid selector"` 归零（或仅剩经确认可接受）。

### B3. iconfont 图标不显示（font-family 透传问题）
- **症状**：`<svg-icon>` 图标（54 处）空白/豆腐块。
- **根因**：APP 端图标 = `<text class="iconfont">{{unicode}}</text>`，`font-family:"iconfont"` 只在全局 `App.uvue → iconfont-app.css`，styleIsolation 2.0 下透传不进 svg-icon 组件。drops 日志里 `.iconfont`/font-family 没被丢，印证是隔离透传。
- **修法**：`svg-icon.uvue` 的 `iconStyle` 内联 `font-family: iconfont`（内联不受隔离影响）。或组件 defineOptions 'app'（B1）。
- **关联**：B1 的典型案例。

### B4. 薄壳页（组件作页面根）不撑满高度
- **症状**：智能体 tab / 应用页（模板仅一个子组件）塌成内容高度。
- **根因**：组件根 `.container` 的 `height:100%` 只写在 `#ifdef H5` 分支，`#ifdef APP` 分支无 flex/height。vapor/APP 下组件 host 不带高度 → 塌。
- **修法**：组件根 APP 分支加 `flex: 1`（页面是 flex column，flex 子项不依赖 host 高度解析）。

### B5. 页面背景非白
- **症状**：会话页等背景透灰。
- **根因**：vapor 默认页背景非白；页根没显式 `background-color`（VDOM 时代靠默认白底）。
- **修法**：页根显式 `background-color: #ffffff`（其它主 tab 都有，个别页漏）。

---

## C. 模板编译

### C1. 多行 v-if / v-else-if 不求值 — **隐蔽**
- **症状**：`v-if="` 换行后才写条件的分支，整段不渲染（条件不求值）。radio/select 共用一个多行 `v-else-if` → 都不渲染（易误判为数据问题）。
- **根因**：vapor 编译器不正确求值**多行属性值**的 v-if。单行 `v-if="a || b && c"` 正常。
- **修法**：压成单行；或把条件挪进 `<script setup>` 函数（如 `isRadioLike(field): boolean`），模板 `v-if="fn(x)"`。
- **排查**：python 扫 `v-(else-)?(if|show)\s*=\s*"` 后本行 `"` 数 < 2。

### C2. `<text>` 内嵌 `<text v-if>` 丢外层文本
- **症状**：`<text class="label">{{label}}<text v-if="required">*</text></text>` → required 时 label 整条消失。
- **根因**：vapor 下 `<text>` 内嵌带 `v-if` 的 `<text>`，外层文本丢失。
- **修法**：内联表达式 `<text>{{ label }}{{ required ? '*' : '' }}</text>`；或拆兄弟节点（view 内平级两个 text，可各自设色，如红色必填星号）。

### C3. stray `}`（BEM 反嵌套遗留，致命编译错）
- **症状**：`Error: unmatched "}"`，编译失败。
- **根因**：SCSS 反嵌套（B2）时漏删嵌套层闭合括号。
- **修法**：删多余 `}`。
- **排查**：python 逐行算 style 段括号深度（深度变负处即多余 `}`）。注意排除 JS 里 `'<style'` 字符串、`content:"{"` 的误报。

---

## D. 组件 / 第三方

### D1. lime 组件全崩（getDrawableContext + l-icon）— **整类移除**
- **症状**：`Error: Method not implemented. at UniViewElementImpl2.getDrawableContext`，渲染 watcher 崩 → 整卡（含同卡非 lime 部分）都不渲染。或 `[lime-icon getFileSystemManager] No such file` 崩。
- **根因**：lime 0.x 用 **Drawable API** 渲染（`getDrawableContext()`：lime-style/hairline 画边框、lime-loading spinner、l-checkbox 对勾、l-button 经 hairline）；vapor **未实现 getDrawableContext**（官方 TODO）。且 `import lCascader` 等在**模块加载即触发 lime-icon 读 `icons.json`**（www 里缺）→ 崩。
- **修法**：**vapor 下把 lime 组件换成原生**（`<view>+<text>+svg-icon`+`:class` 状态；spinner 用 vapor 安全的 spin-loading）。已 de-lime：`mcp-ask-question-card`（l-button/l-checkbox）、`acp-permission-card`（l-button）、`new-conversation-set`（l-cascader 移除，待原生 picker）。**业务代码不直接调 getDrawableContext**（全在 uni_modules/lime-* 内），故 de-lime 业务文件即消除该错。
- **排查信号**：`Method not implemented at ...getDrawableContext` 或 `lime-icon getFileSystemManager` → 找当前屏的 `<l-` 标签。
- **注**：lime-v4（官方 vapor 兼容版）源码非公开，对齐延后（记忆 `lime-v4-acquisition-gated`）。

### D2. 原生 `<radio>` 偏大
- **症状**：radio 控件比预期大。
- **修法**：`<radio class="..." color="#1677ff">` + CSS `transform: scale(0.7)`（行高紧可用 wrapper view 固定高度）。

### D3. App.uvue 生命周期混写（编译错）
- **症状**：`[vue/compiler-sfc] Unexpected token` 在 `onShow:` 等。
- **根因**：onLaunch(() => {...}) 里混入 options 式 `onShow: function()` / `onHide:` / `onLastPageBackPress:`（options→composition 转换没做干净）+ 重复块。
- **修法**：重写为干净 composition hook（`onLaunch`/`onShow`/`onHide`/`onLastPageBackPress` 各自独立 `(() => {})`，去重）。用标准 `onShow`/`onHide`（非 `onAppShow`）。

---

## E. 排查通用口诀

1. **样式/图标没生效** → styleIsolation（B1）/ 选择器被丢（B2）。
2. **整段不渲染（无报错）** → 多行 v-if（C1）/ 嵌套 text（C2）。
3. **Method not implemented / lime-icon 崩** → lime（D1），找 `<l-`。
4. **编译 unmatched }** → BEM stray `}`（C3）。
5. **uts 插件 uniappxv/fnJS** → libVapor 注入（A2）。
6. **幽灵报错行号对不上** → CLI×UI 缓存竞争（A3），以 UI 为准。
7. **标准基座上一登录 / 一用某功能就 `NoClassDefFoundError` 被 3 秒杀** → 缺三方 AAR（G1），跑 `scripts/vapor/standard-base-missing-classes.mjs`。
8. **`NoClassDefFoundError: …$-CC` / `…$-EL`，任意 Activity 一停就崩** → Android 17 去掉了脱糖伴生类（G2）。
9. **浮层里的列表滑不动、点击正常** → 开了原生下拉刷新的 scroll-view（H1）。
10. **弹层时有时无，只出蒙层或什么都不出，没报错** → Android 蒸汽上直接用了官方 `page-container`（H2），换成 `uni-modal-popup`。
11. **浮层关掉再打开后里面的东西点不到，或者开合几次后面板不绘制** → 面板上挂了 CSS `transition` / `animation`（H3），去掉。
12. **「无响应」弹窗反复出现、点击被吃** → 先看是不是出过 ANR 的旧进程（I1），重启应用成新进程。

---

## F. vapor 基线环境

- HBuilderX 稳定版 `5.23`（蒸汽模式 vapor 需 5.21+，稳定版 5.23 即可；2026-08-13 起统一稳定版，无需 Alpha）
- Android 离线 SDK `Android-uni-app-x-SDK@14987-5.23`（与 HX 严格配套）
- manifest：`uni-app-x: { vapor:true, styleIsolationVersion:"2", vapor-render-target:"bytecode" }`
- 打包：`make app-resource`（HX）→ `make base-android`（gradle 离线基座）；vapor 业务编成 `app-service.js` 字节码，业务不落 .kt
- 自定义基座 S3 分发：`make base-publish --flavor vapor --no-latest`（详见 `docs/custom-base-distribution-s3.md` / 记忆 `vapor-custom-base-s3-flavor`）

---

## G. 标准调试基座上运行（2026-12-09，HBuilderX 5.34）

蒸汽自定义基座出到当前版本之前，页面层的验证只能跑 HBuilderX 标准基座。标准基座和自定义基座的差别是：**只加载各 uts 插件自己的 `classes.dex`，插件 `config.json` / `libs` 里声明的三方 AAR 一个都不带**。下面两条都是这个差别引出来的，与蒸汽模式本身无关（VDOM 标准基座同理）。

### G1. 缺三方 AAR → `NoClassDefFoundError` 冲出协程 / 工作线程，3 秒后进程 `SIG: 9`
- **症状**：启动或登录后应用闪退；设备日志里是 `[ERROR][___Connect_…___]---BEGIN:EXCEPTION---java.lang.NoClassDefFoundError: Failed resolution of: Landroidx/core/telecom/CallControlScope;`，3 秒后 `Sending signal. PID: … SIG: 9`（`dumpsys dropbox` 里没有记录，别去找 crash 条目）。
- **根因**：`NoClassDefFoundError` 是 `Error`，Kotlin / UTS 的 `catch (e: Exception)` 接不住；冲出 `scope.launch` 的协程或 executor 线程后走未捕获异常处理，进程被杀。几个容易误判的点：
  - **ART 上 `check-cast` / `instance-of` 指向缺失类时，值是 null 也抛**（Android 17 模拟器实测）——「字段是 null 就不会走到」不成立。`sget` / `iget` 和只出现在方法签名里的类型不会触发解析。
  - UTS 里不带类型的 `catch (e) {` 编出来是 `catch (e: Throwable)`，能接住；写了 `: Exception` 的接不住。
- **清点**：`adb shell pm path io.dcloud.uniappx` → pull `base.apk`，跑 `node scripts/vapor/standard-base-missing-classes.mjs <base.apk>`（列出每个插件引用了但基座 / 框架里没有的类）；加 `--methods <插件名> --class <简单类名>[:<方法名>]` 看某个方法里哪些指令执行到就会触发解析。当前结果：`nuwax-voip` 缺 `androidx.core.telecom` 6 个、`io.livekit` 43 个、`okhttp3` 的 3 个 Kotlin Companion；`nuwax-uni-math` 缺 QuickJS 4 个、MathView 3 个；`nuwax-android-pull-action` 缺 SmartRefreshLayout 8 个；`nuwax-esp-provisioning` / `nuwax-image-viewer` / `nuwax-livekit` 各缺自己那套。
- **修法**（已落地，都只在「类不在」时生效，自定义基座行为不变）：
  - `VoipBridge.kt`：`telecomAvailable`（`Class.forName` 惰性探测）为 false 时 `initialize` 不注册 Telecom、`adopt` 在碰 Telecom 类之前按 `CALL_SYSTEM_UNAVAILABLE` 失败、`finish` 不起 Telecom 清理协程；协程作用域加只收 `LinkageError` 的 `CoroutineExceptionHandler`，兜住其余后台协程。
  - `nuwax-uni-math/utssdk/app-android/index.uts`：`MathSvgEngine` 的四处 `catch (e: Exception)` 改成不带类型的 `catch (e)`，缺 QuickJS 时按原设计回 `{ error }` 再兜底 proxy。
  - `nuwax-android-pull-action`、`nuwax-image-viewer` 原本就在 Kotlin 侧 `catch (error: Throwable)` 后回退系统方案，没动。
- **排查信号**：`NuwaxVoip` 的 trace 停在 `initialize requested` / 系统日志里有 `Unable to start service …/com.nuwax.voip.VoipCallService: not found`，随后 `NoClassDefFoundError`。标准基座上通话、会议、ESP 配网仍然不可用，其余功能应照常。

### G2. Android 17 启动类路径里没有 `-CC` / `-EL` 脱糖伴生类
- **症状**：`FATAL EXCEPTION: main java.lang.NoClassDefFoundError: Failed resolution of: Landroid/app/Application$ActivityLifecycleCallbacks$-CC;` at `…$appActivityLifecycle$1.onActivityPreStopped`。只要注册过 `ActivityLifecycleCallbacks`，之后任意 Activity 一 stop（跳系统页面、回桌面、HBuilderX 同步后重启应用）必崩；停在登录页不动反而没事。
- **根因**：匿名对象没有覆写接口的默认方法（`ActivityLifecycleCallbacks` 在 API 29 加了 14 个 `onActivityPre*` / `onActivityPost*`），kotlinc 为它们生成桥接，去调 D8 放在框架命名空间下的伴生类 `…$-CC`。Android 17（API 37）的 `framework.jar` / `core-oj.jar` 里已经没有 `-CC` / `-EL` 类（旧的按 `Comparator$-CC` 调 `sortedBy` 比较器的桥接同理，只是没人回调到它）。
- **修法**：实现了带默认方法的框架接口的类，把默认方法**全部显式覆写**（空的也写）。已落地：`VoipBridge.appActivityLifecycle`、`MeetingFloatingWindow.lifecycle`（各补 14 个空覆写）。检查办法：清点脚本会把 `-CC` / `-EL` 引用单列出来（加 `--boot <从设备 $BOOTCLASSPATH 拉下来的 jar 目录>` 可核对目标设备）。
- **遗留**：HBuilderX 5.34 标准基座自己还引用着 250 个 `-CC` / `-EL` 类型（androidx.camera 等），走到那些路径同样会崩，要等 DCloud 换新版编译器重出基座；主线同样是这份插件代码，Android 17 正式版落地前需要同步修。

---

## H. 触摸与滚动（2026-12-09，HBuilderX 5.34 标准蒸汽基座，Android 17 模拟器）

### H1. 浮层里开着原生下拉刷新的 scroll-view 滑不动
- **症状**：首页项目 / 任务抽屉（`components/project-task-drawer`，`position: fixed` + `z-index: 999` 的覆盖层）里的列表，手指上滑 / 下滑都不动；点行展开、左滑关抽屉、JS 的 `touchstart` / `touchmove` 都正常。
- **定位**：只把列表上的 `:refresher-enabled` 关掉就能滑，别的不动；同一个包里通讯录、待办、系统消息这些页面级列表都开着下拉刷新，滑动正常。所以条件是「原生下拉刷新 + 浮层」同时成立，单独哪一个都没事。
- **原因**（反编译标准基座的运行时，加上 jdb 看触摸命中的结果）：蒸汽的触摸由页面根节点统一分发，先在 JS 侧做命中测试，再决定要不要把事件转给原生视图。它只认一种滚动容器：元素的 `nativeView.androidView` 是 `UniNestedScrollView`（`io.dcloud.uniappxv.ui.scrollview.b`）。`refresher-enabled` 打开后，scroll-view 的原生视图外面多一层刷新容器（`io.dcloud.uniappxv.ui.refresh.a`，里面才是滚动视图），运行时就认不出它是 scroll-view。页面级列表里事件照样顺着原生视图树传下去，所以能滑；浮层里不再转给原生，手势落空。浮层里具体卡在哪一步没有逐指令确认，以现象和对照实验为准。
- **修法**（已落地）：蒸汽 Android 上抽屉列表关掉原生刷新，用列表上已有的 `touchstart` / `touchmove` / `touchend` 自己做「顶部下拉、松手刷新」：列表在顶部（`scrollTop <= 0`）单指下拉，纵向位移到约 140rpx、且横向位移不超过纵向，松手触发 `handleRefresh()`；刷新完成前不重复触发。VDOM、iOS、鸿蒙分支不变。
- **取舍**：没有原生子刷新的跟手阻尼和刷新动画，下拉时列表不跟着手指走，触发后以 toast「刷新」提示。
- **没验的**：iOS / 鸿蒙蒸汽没有验证过这个运行时结构；`page-container` 弹层里的列表见 H2。

### H2. `page-container` 弹层时有时无：只出蒙层或什么都不出，点蒙层关不掉
- **症状**：`uni-modal-popup`（全 App 47 个文件、54 处）打开后面板经常不出来。干净进程里重复「首页输入框 + → 使用／选择技能」10 次，面板只出来 2 次：有的只有 40% 黑蒙层、面板不显示，点蒙层没反应（返回键能关）；有的连蒙层都没有。首页「+」菜单、模型选择也有失败。没有任何异常日志。
- **现象细节**：在 `uni-modal-popup` 里加日志，`open` → `beforeenter` → `enter` → `afterenter` 每次都按序触发，业务侧状态完全正常。`adb shell dumpsys activity top` 看原生视图树：成功时页面根节点下多出一棵弹出层子树（蒙层 + 面板）；失败时要么只有全屏蒙层、面板子树被置成 GONE（关掉以后还留在树里），要么两个都没挂上。
- **原因**：官方 `page-container` 在蒸汽上每次 `show` 变 true 才动态创建 fixed 的弹出层，起始态在屏外（`translateY(100%)`），隔两帧再加 `uni-page-container-popup-enter` 类滑进来。5.34 标准基座的 Android 蒸汽运行时上这一步不稳，内容越重越容易丢：首页「+」菜单最轻，基本都能出来；技能选择最重，十次丢八次。丢在运行时哪一步没有查到（JS 侧看不到异常），根治要等 DCloud。
- **修法**（已落地）：`uni-modal-popup` 在 `APP-ANDROID && VUE3-VAPOR` 下不用 `page-container`，换成自绘覆盖层：
  - 组件一挂载就建好一个 `position: fixed` 的全屏层，藏着；打开只切显隐。
  - 蒙层、host、面板这些内容等首次打开、层显示出来之后隔一帧再建（隐藏的层里建出来的节点不一定会显示），之后一直留着，不再销毁。
  - 只有蒙层做淡入淡出（opacity 过渡）；面板不做任何动画，原因见 H3。
  - 空白处点击走 host / 层的 `@tap`。原版那块近透明全屏 `tap-mask`（三星上接管 page-container 原生遮罩触摸用的）不保留：自绘层用不着它，而且它是每次打开都重新创建的全屏可点节点，放在 host 外面会盖住整个 host（第一版实测首次打开面板里的东西就点不到）。
  - `beforeenter` / `enter` / `afterenter` / `beforeleave` / `leave` / `afterleave` / `update-visible` 的时机与原来一致。返回键仍走 `popupBackRegistry`（页面 `onBackPress` 里 `closeTopPopup`），和原来一样：只有接了 `onBackPress` 的页面（`pages/index`、`pages/tab-shell` 等）才会用返回键关弹层。
- **和 page-container 的差别**：没有滑入滑出动画（蒙层照常淡入淡出）；圆角不走 `round` 属性，由面板自己的样式决定；`custom-style` 不再生效（全仓没有调用方在用）；下滑关闭不跟手，判定偏保守——朝关闭方向、明显压过另一个方向、位移超过 120px 且速度超过 0.3px/ms 才关，面板里的列表不会被普通滚动误关。
- **实测**（12-09，标准蒸汽基座，emulator-5556）：
  - 面板还带关键帧动画的中间版本：同一进程里「+」菜单、技能、专家、连接器、资料库弹层各开关 10 次，全部可见、返回后全部消失；点蒙层关闭、点面板内非交互区不关闭、弹层里列表滚动都正常。
  - 最终版（面板不做动画）：登录页的语言选择弹层上验了首次打开 / 关掉再打开都能点、点蒙层能关、连续打开 15 次都可见。首页那几个弹层在最终版上**还没复验**（验到一半登录态被同账号互踢下线，见 I4）。
- **清点**：直接用 `<page-container>` 的业务文件只有 `expert-quick-popup` 一处，且在 `#ifdef APP-IOS` 里，Android 蒸汽不受影响。新代码不要在 Android 蒸汽上直接用 `page-container`（规约 V38）。

### H3. 自绘浮层的面板不能挂 CSS `transition` / `animation`
- **症状**（12-09 标准基座，Android 17 模拟器；改 `uni-modal-popup` 时逐个对照出来的）：
  1. 面板用 `transition` 做进场位移（`transform: translateY(100%)` → 去掉）：同一个页面上第一次打开时面板里的东西能点，关掉再打开就点不到——点菜单项被当成点了空白，弹层直接关掉。只过渡 `opacity` 也一样：再打开时触摸能进面板，但合不成点击。
  2. 面板改用关键帧动画（`animation`）做进出：再打开能点了，但首页模型选择弹层开关 5 次后，第 6 次起面板不再绘制——`dumpsys activity top` 里层、蒙层、host、面板都是 VISIBLE、面板位置正确，截图取样蒙层在（整屏亮度 255 → 153），面板区域还是暗的；同一个页面上别的弹层正常；这个实例之后换任何类都恢复不了。
- **对照实验**（同一个包里用开关切，每项都在新页面实例上验「首次打开 / 关掉再打开，点面板里的菜单项」）：

| 面板的动画写法 | 关掉再打开后点菜单项 |
|---|---|
| `transform` 位移 + `transition` | ✗ 触摸落在面板外（只有 host 收到 touchstart） |
| `opacity` 淡入 + `transition` | ✗ 面板收到 touchstart，点击合不成 |
| `transform` 位移、不加 `transition` | ✓ |
| 关键帧 `animation` | ✓ 能点，但开合几次后面板不再绘制（症状 2） |
| 不做任何动画 | ✓ |

  动画结束后加 1px 外边距逼一次重新布局，救不回来，所以不是布局坐标没刷新。运行时里卡在哪一步没有逐指令确认。
- **规约**：自绘浮层的面板（浮层里要能点的那棵子树的根）不挂 `transition` / `animation`，也不要在它上面改 `transform` / `opacity`；淡入淡出放在没有交互的蒙层上。`components/project-task-drawer`（首页项目 / 任务抽屉）的面板用行内 `transform: translateX(...)` + `transition` 做跟手，目前实测没出问题（它的 `transform` 一直在、只是数值变），但属于同一类写法，动它的时候要回归「关掉再打开后还能不能点」。
- **没验的**：iOS / 鸿蒙蒸汽；页面普通元素（不在浮层里）带 `transition` 的节点有没有同样的问题没有测——业务里这类写法很多、日常在用，暂时只当浮层面板的限制。

## I. 标准基座模拟器回归的注意事项（2026-12-09，都是环境问题，不是应用代码）

1. **出过一次 ANR 的进程会反复弹「无响应」**：系统事件日志（`logcat -b events | grep am_anr`）里只有一条，但之后每次点击后约 5 秒都可能再弹一次，并吃掉下一次点击。统计前先看有没有 `am_anr`；有就把应用重启成新进程再测。本次那条 ANR 是宿主机负载高、启动时主线程卡在存储的 `fdatasync` 上造成的。
2. **`com.google.android.nfc` 崩溃循环**（镜像没有 NFC HAL）：每 3 秒重启一次、刷大量日志，把 logcat 主缓冲区 2 分钟就冲掉，还占 CPU。自己专用的模拟器上可以 `adb root` 后 `pm disable-user --user 0 com.google.android.nfc`（用完 `pm enable com.google.android.nfc` 恢复）。
3. **宿主机负载高时整机卡顿**：load 到 30–50 时模拟器里 system_server 也掉帧，应用启动会出真的 ANR。HBuilderX 启动也更容易卡在「手机无响应？」，重跑一次同步即可。
4. **同一个测试账号只能一处登录**：别的会话用同账号在别的包 / 模拟器上登录，会把这边踢下线（启动后事件轮询报 `code=4010`，回到登录页）。并行会话别共用账号，也别往别人的模拟器上装包。
