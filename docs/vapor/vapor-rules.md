# 蒸汽（Vapor）模式规则清单

> 适用：`feat/nuwa-zhuoda-2026.12-vapor` 及后续所有 vapor 线，特别是 `feat-2026.11`（主线 VDOM）合入后的全量代码批量修复。
> 配套审计脚本：[scripts/vapor/audit-vapor-rules.mjs](../../scripts/vapor/audit-vapor-rules.mjs)（规则编号一一对应）。
> 上一代规约（仍有效，本文引用不重复展开）：[vapor-scss-flatten-rules.md](vapor-scss-flatten-rules.md)、[vapor-known-issues.md](vapor-known-issues.md)、[vapor-tech-debt.md](vapor-tech-debt.md)。

**四个来源**（每条规则均已标注）：

- **A 官方蒸汽模式规则**：权威依据。本地知识库 `HBuilderX/plugins/hbuilderx-ai-chat/uni-agent/knowledges/uni-app-x/docs/app-vapor.md`（与在线 https://doc.dcloud.net.cn/uni-app-x/app-vapor.html 同源）、`css/common/selector.md`、`css/common/style-isolation.md`、`page.md`、`collocation/manifest.md`、`component/scroll-view.md`、`component/swiper.md`、`release.md`；每个属性 / API 的兼容性表（`css/README.md`「不支持拍平的 CSS 属性」、`component/common.md#flatten`、各 `api/*.md`）；类型声明里的 `@uniPlatform` 注解（`unixVer` = VDOM、`unixVaporVer` = 蒸汽，路径见 `doc-vapor-x.mjs` 文件头）；迁移 skill `skills/migrate-uniappx-vdom-to-vapor/SKILL.md`。本机 HBuilderX 5.34.2026102909；旧 vapor 线改造时为 5.23/5.24。
- **B 旧 vapor 线已定规约**：`feat/nuwa-zhuoda-2026.07-vapor` 2026-08 改造沉淀，出处为上列 docs/vapor 文档与配套提交。
- **C 本次固化/补充**：本次梳理从旧线提交抽样固化、对主线预扫发现的新模式、以及工程约束。
- **D 官方兼容表里「VDOM 可用、蒸汽为 x」的条目**：12-08 逐条复核时补出。A 组是官方蒸汽总览页 + 迁移 skill 列的规则，覆盖不到兼容性表的全量条目（`main.uts` 的 `app.mixin`、带 `flatten` 的 `<text>` 用 `lines` 都是审计 0 而实际有问题）。

**确定程度**：

- ✅ 已由官方文档确认（权威，直接照做）
- 🔧 来自旧 vapor 线实践（真机/UI 走查验证过，官方文档未覆盖或不写明细）
- ⏳ 待编译验证（结论可疑或依赖 HX 版本，批量修复前先跑一次编译核对）

---

## ① 一页速查表

| 编号 | 一句话规则 | 来源 | 确定程度 | 自动检测 |
|---|---|---|---|---|
| V01 | 页面/组件只用组合式 API（`<script setup>`），禁选项式 `export default` | A | ✅ | 自动（error） |
| V02 | 禁 `mixins`，抽成 composable 合并进 setup；全局混入同属此类——`defineMixin` + `app.mixin`（蒸汽里是空操作）、`app.use`、`globalProperties`、`$forceUpdate` 都不支持 | A | ✅（运行时实证） | 自动（error） |
| V03 | 选择器只认单 class 与分组：后代/子代/兄弟/标签/id/属性选择器运行时**整条静默丢弃** → BEM/hoist；拍平后的源序约束见 V36 | A | ✅ | 自动（error）+ 编译产物源序复核（V36） |
| V04 | 复合选择器 `.a.b`、`&.x` 同样整条丢弃 → BEM 变体单类（R3） | A | ✅ | 自动（error） |
| V05 | 伪类/伪元素（`:hover/:active/:last-child/:focus-within/::before`…）整条丢弃 → 条件状态类 / hover-class / unicode 直显；`:hover/:active` 可接受丢弃 | A | ✅（修法 🔧） | 自动（error） |
| V06 | 样式隔离 2.0：组件默认 `isolated`，依赖全局样式的组件必须 `defineOptions({ styleIsolation: 'app' })` | A | ✅ | 近似（warn） |
| V07 | `scroll-x`/`scroll-y`/`rebound`/`type` 已废弃，vapor 被忽略 → 用 `direction`（横滚 `direction="horizontal"`）与 `bounces`；官方兼容表里「VDOM 可用、蒸汽为 x」的其它属性（slider 的 `block-size`/`activeColor`/`backgroundColor` 等）→ class 定制，VDOM 属性用 `#ifndef VUE3-VAPOR` 隔离 | A | ✅ | 自动（error） |
| V08 | 官方称蒸汽下布尔属性默认值统一为 false、要求显式绑定；**5.34 运行时实证**：JS 定义的内置组件（input/textarea `adjust-position`、video `controls` 系列、page-container `overlay`…）默认值仍是 true，真正消失的是 V07 里被废弃的属性；只剩 scroll-view（原生元素）的 `bounces`/`show-scrollbar` 默认值待实机确认 | A | ⏳（仅 scroll-view 待确认） | 人工 |
| V09 | `list-item` 的 v-for 必须带 `:key`；list-item/list-view 同文件；仅第一个带 `:key` 的 v-for 复用，其余降级 view | A | ✅ | 部分（`:key` 自动） |
| V10 | uvue 页面/纯 uts 文件禁 `java.*`/`android.*`/`UTSAndroid`/`UTSiOS` → 下沉 uts 插件（`uni_modules/*/utssdk/` 内不受限） | A | ✅ | 自动（error） |
| V11 | uts 兼容模式组件不再支持；`uni-loading`→内置 `loading`、`uni-popup`→`page-container` | A | ✅ | 部分（标签自动） |
| V12 | manifest 三件套：`uni-app-x.vapor:true` + `styleIsolationVersion:"2"` + `vapor-render-target:"bytecode"` | A | ✅ | 自动（error） |
| V13 | 双模（vapor+VDOM）共存的插件/文件用条件编译 `#ifdef VUE3-VAPOR` 分支 | A | ✅ | 人工 |
| V14 | 最低系统版本：Android 6.0+（target 36）/ iOS 15+ / 鸿蒙 API 20+ | A | ✅ | 人工 |
| V15 | Web/小程序仍按 VDOM 运行：评审时勿把 App 端 vapor 行为套用到 H5，反之亦然 | A | ✅ | 人工 |
| V16 | 视图层（template/style）编译为字节码/机器码；业务代码进 `app-service.js`，不落 .kt；改样式后必须重导资源 | A | ✅ | 人工 |
| V17 | Element API 无 Drawable（`getDrawableContext` 未实现，官方 TODO）→ 业务代码禁 lime 组件（`<l-*>`、`lime-*` import） | A（禁令 🔧） | ✅ | 自动（error） |
| V18 | vapor App 端页面默认可滚动（与 web/小程序拉齐）：删掉旧「条件编译包一层 scroll-view」写法 | A | ✅ | 人工 |
| V19 | SCSS 反嵌套按 R1–R6 细则手动逐文件执行（不上批量脚本）；违规由 V03/V04 检出 | B | 🔧 | 方法论（人工） |
| V20 | 多行属性 `v-if="` 换行写条件 vapor 不求值（整段不渲染）→ 压单行或抽 script 函数 | B | 🔧（5.34 待复验） | 自动（error） |
| V21 | `<text>` 内嵌 `<text v-if>` 丢外层文本 → 内联表达式或拆兄弟节点；嵌套 `<text v-for>`（分段行内排版）无等价改写，登记为 V21F 待实机复验 | B | 🔧（5.34 记有修复，仍规避） | 自动（error）/ V21F info |
| V22 | 薄壳页（模板仅一个子组件作页面根）：组件根在 APP 分支加 `flex: 1` | B | 🔧 | 人工 |
| V23 | 页面根显式 `background-color: #ffffff`（vapor 默认页背景非白） | B | 🔧 | 人工 |
| V24 | web-view：蒸汽包 `createWebviewContext()` 返回的 context **没有 evalJS**（5.34 复验仍在）→ 返回值一律经 `ensureWebviewContextEvalJS(ById)` 补齐，或元素级 `UniWebViewElement.evalJS`；context 的 `reload` / `back` / `forward` / `stop` 同样缺，由同一个 shim 转发到元素 | B | ✅（12-02 实证） | 自动（error） |
| V25 | reactive 数组元素属性修改不触发重渲染 → `arr.value = arr.value.slice()` / `splice(0, len, next)` 整体替换；事件回调、异步回填里改行字段后必须补刷新 | B | 🔧 | 人工（`find-row-writes.mjs` 清点候选） |
| V26 | iconfont：组件内 `<text class="iconfont">` 必须 `font-family` 内联（或 defineOptions 放开全局） | B | 🔧 | 近似（warn） |
| V27 | `<swiper-item>` 禁止被 `<template v-for>` 包裹（断 provide/inject → 启动期 NPE）；v-for 直接上 swiper-item | C | 🔧 | 自动（error） |
| V28 | vapor Android 入口 Activity 是 `io.dcloud.uniappxv.UniAppActivity`（VDOM 为 `io.dcloud.uniapp.UniAppActivity`）；影响 push-send 华为角标 `class` 等 | C | 🔧 | 自动（error） |
| V29 | 工具链：Java 17（JVM target 17）/ minSdk 23 / targetSdk 36 | C | 🔧 | 人工 |
| V30 | `<web-view>` 本地 src 带 query/hash 时，蒸汽包改传绝对路径（`resolveLocalWebViewSrc`）：模块把整串 src 当文件名 canonicalize，长 hash 抛 `File name too long` | C | ✅（模拟器实证） | 人工 |
| V31 | `:style` 对象不写值为 undefined 的键（蒸汽运行时逐键报 `invalid value`）→ 条件写入 | C | ✅ | 人工 |
| V32 | `JSON.parse` 无效/空输入会抛异常（页面是 JS 引擎语义，不是 UTS 的静默失败）→ 包 try/catch 或先校验 | C | ✅ | 人工 |
| V33 | 元素级 `addEventListener` 收到的 uts 组件自定义事件（如 `<editor>` 内层 web-view 的 `message`）不带 `detail` → 读 `detail.*` 前判空；模板 `@message` 绑定不受影响 | C | ✅（模拟器实证） | 人工 |
| V34 | `flatten`（拍平）元素不创建独立元素、画在父级上：不能绑事件；`z-index` / `background-image` / `background-clip` / `pointer-events` / `visibility` / `text-decoration` / `lines` / `position: fixed` 不生效；view 带非拍平子元素时 `transform` / `overflow` / `display` / `opacity` 对子元素不生效 → 用了这些的元素不要拍平。**非拍平元素不受限** | D | ✅ | 自动（error，近似） |
| V35 | 官方兼容表 / 类型注解里「VDOM 可用、蒸汽为 x」的 API、钩子、字段：逐项对账，能换的换（页面 `onShow` 全局钩子 → `uni.onAppRoute`；`onResize` 的 `size` → 回读 `uni.getWindowInfo()`），没有替代的登记为平台限制（鸿蒙蒸汽的 tabBar 动态 API 等） | D | ✅（文档 x ≠ 运行时没有，要拿运行时核实） | 人工（`doc-vapor-x.mjs --usage` 清点） |
| V36 | 后代 / 复合选择器拍平成单类后优先级从 (0,2,0) 掉到 (0,1,0)，原来靠优先级取胜的状态样式只能靠源序：变体 / 状态规则（`.a--x`、`.a__b--x`、`.a-active`、`xxx-on`）必须排在基础规则之后；hoist `&--x` 不能把子规则放到父规则前面——否则声明静默失效，不报错 | C | ✅（12-08 全仓清出 16 条） | 自动（`check-compiled-css.mjs` 源序复核，error） |
| V37 | 浮层（`position: fixed` / z-index 覆盖层）里的 `scroll-view` 不开原生下拉刷新：蒸汽 Android 的触摸分发认不出被刷新容器包住的 scroll-view，列表滑不动、点击正常（页面级列表不受影响）→ 关掉 `refresher-enabled`，用列表上的 touch 事件自己做下拉刷新 | C | ✅（12-09 模拟器实证，抽屉已改） | 人工 |
| V38 | Android 蒸汽上不直接用官方 `page-container` 做弹层：它每次打开才动态创建 fixed 弹出层，5.34 运行时上时序不稳（同一个底部弹层重复打开十次只出来两三次）；弹层一律走 `uni-modal-popup`（蒸汽 Android 分支是自绘覆盖层：常驻挂载的 fixed 全屏层、只切显隐，内容首次打开、层显示出来后再建） | C | ✅（12-09 模拟器实证） | 人工 |
| V39 | 自绘浮层的面板（浮层里要能点的那棵子树的根）不挂 CSS `transition` / `animation`，也不在它上面改 `transform` / `opacity`：挂了 `transition` 的弹层关掉再打开就点不到，挂 `animation` 的开合几次后面板不再绘制；淡入淡出放在没有交互的蒙层上 | C | ✅（12-09 模拟器对照实证，`uni-modal-popup` 已改） | 人工 |
| V40 | 蒸汽 Android 上弹层不再自带「盖住一切」：`uni-modal-popup` 的自绘覆盖层和抽屉、其它 fixed 浮层在同一个层叠上下文里，要盖在它们上面的弹层必须显式给更高的 `z-index`（主线靠 `page-container` 是原生层，不写 z-index；同为 999 时上下只靠挂载先后） | C | 🔧（12-10 静态处理，待模拟器目检） | 人工 |

---

## ② 每条规则详细说明

### A 组 · 官方蒸汽模式规则

#### V01 仅组合式 API

vapor 的 vue 框架只支持 `<script setup>` 组合式；选项式（`export default { data() ... }`）不被支持。

反例（主线 `components/agent-intervention/mcp-ask-question-card/mcp-ask-question-card.uvue`、`App.uvue` 均为选项式）：

```vue
<script>
export default {
  data() { return { visible: false } }
}
</script>
```

正例（vapor 线 `components/svg-icon/svg-icon.uvue`）：

```vue
<script setup lang="uts">
const sizeNum = ref<number>(32)
</script>
```

转换要点（迁移 skill 约束）：只加必要的 `setup`，不自动加 `lang`；watcher 保留 source/deep/immediate/清理逻辑；页面生命周期（onLoad/onShow…）不能机械替换成组件生命周期。第三方 uni_modules（uni-icons、lime-button 等）里的选项式同样要在合并时升级或移除。

#### V02 禁 mixin

`mixins: [...]` 直接去掉，把 mixin 的 data/computed/watch/methods/生命周期合并进当前组件组合式代码，或抽普通 composable。`uniCloud.mixinDatacom` 改组合式：`defineProps({...uniCloud.datacomProps})` + `uniCloud.useDatacom(props)`（HX 5.32+）。

**全局混入也算**（12-08 漏过一次）：主线合入的 `main.uts` 用 `defineMixin({ onShow() { recordDiagnosticPageShow() } })` + `app.mixin(...)` 给所有页面挂诊断打点。蒸汽里 `app.mixin` 是空操作（5.34 iOS 蒸汽运行时 `mixin(d){return p}`），打点静默失效。审计当时只认组件的 `mixins:` 选项，现在 `defineMixin(`、`app.mixin(`、`app.use(`、`globalProperties`、`$forceUpdate(` 一起报。

蒸汽下的改法：全局页面钩子没有 mixin 可用，改挂**应用路由事件**——`uni.onAppRoute` 在目标页 `onShow` 之后触发，三端蒸汽 5.25+ 支持（类型注解 `unixVaporVer: "5.25"`）。和 mixin 的差别：从后台回到前台、路由没变时不会触发。`main.uts` 里两套写法用 `#ifndef VUE3-VAPOR` / `#ifdef VUE3-VAPOR` 分开。

#### V03 关系选择器整条丢弃（BEM/hoist）

运行时只认 **单 class 选择器** 与 **分组选择器**（`.a, .b`）。以下全部**整条静默丢弃**（不是告警，是直接失效）：后代 `.a .b`、子代 `.a > .b`、兄弟 `.a + .b` / `.a ~ .b`、标签 `view`、id `#x`、属性 `[type=text]`（`page` 选择器除外，全平台支持）。SCSS 是编译期方案本身可用，但嵌套编出的就是后代选择器 → 照丢。

修复按 R1–R6（V19）执行：同名唯一就 hoist 顶层单类（R1，默认策略，模板零改动）；融合 amp `&__x` 展开即单类、合规（R2）；同名撞色才 BEM 改名并同步模板（R3）。**hoist / 拍平出来的变体与状态规则要排在基础规则之后**（优先级变了，见 V36）。

反例（主线 `subpackages/pages/login/components/login-form/login-form.uvue`，审计 1107–1202 行一片嵌套）：

```scss
.login-panel {
  .login-segmented { ... }
  .login-fields { .clear-btn { ... } }   /* 编出 .login-fields .clear-btn，丢 */
}
```

正例（vapor 线 `pages/index/home-content/home-content.uvue` 的反嵌套范式）：

```scss
.conv-item { background: #fff; padding: 0 32rpx; }
.conv-item-inner { padding: 24rpx 0; }
.conversation-title { font-size: 30rpx; }
```

补充（官方 selector.md）：只支持「CSS 声明的多个选择器中最后一个规则的变更对 DOM 的更新」——动态改父级 class 不会刷新后代样式，动态 class 绑在目标元素自己身上。

#### V04 复合选择器丢弃

`.a.b`、`&.is-active`、`view.foo`、`#id.x` 编译出的复合选择器整条丢弃。旧线已把业务代码清完（HEAD 扫描业务 0 残留），主线合入后重新出现 51 个业务文件。拆法见 R3：按变体改名 `.diff-line-added` / `.line-number-added`（`components/diff-list-view/components/diff-content-view/diff-content-view.uvue` 是现成样板，commit `30ab74f24`）。

#### V05 伪类/伪元素丢弃

`:last-child`、`:first-child`、`:hover`、`:active`、`:focus`、`:focus-within`、`::before/::after` 全部丢弃。处理分层（旧线规约 R6）：

- **功能性静态伪类**（`:last-child` 去末项间距、`:focus-within` 聚焦边框）→ 模板条件状态类。
  正例（commit `320269e12`，login-form）：

  ```html
  <input ... @focus="phoneFocused = true" @blur="phoneFocused = false" />
  <view class="phone-input-wrapper" :class="{ 'phone-input-wrapper--focus': phoneFocused }">
  ```

  ```scss
  .phone-input-wrapper--focus { border-color: #5147ff; background-color: #ffffff; }
  ```

  `:last-child` 同理转 `--last` 状态类（commit `cc26b603f`，范式 `.msg-list-item--last`）。
- **触摸态**（`:hover`/`:active`）：移动端无意义，**接受丢弃**，保留在 SCSS 里给 H5 用；点击态需求用 `hover-class` 属性。
- **伪元素**：字体图标改 unicode 直显（`<text class="iconfont">{{ unicode }}</text>`）；`::placeholder` 用 `placeholder-class`。

注意：`:hover/:active` 残留会让 V05 永远非零，这是**设计内**的；批量修复时用 `--ignore V05` 看其余，或对 V05 逐条人工分类。

#### V06 样式隔离 2.0 与 defineOptions

vapor 强制样式隔离策略 2.0：组件默认 `isolated`，全局（App.uvue）与页面的同名 class **不透传**进组件。凡组件依赖全局工具类（`.h-full/.flex/.flex-1/.relative`…）或全局 `.iconfont` 字体的，必须放开：

```uts
// vapor styleIsolation 2.0 默认 isolated，放开接收全局样式（工具类/iconfont 等全局 class）
defineOptions({ styleIsolation: 'app' });
```

判断标准（旧线 §9.0，commit `d1486aeb` 一次放开 88 个组件）：组件模板用了「自己 style 里没定义」的全局类 → 加 `'app'`；还需要页面级样式 → 升 `'app-and-page'`；App.uvue 应用根与无全局类的纯模板组件不加。官方无项目级开关，只能逐组件。外部定制子组件样式走 `externalClasses`（见 style-isolation.md），不要靠放开隔离兜底。

#### V07 scroll-x/scroll-y 废弃 → direction

vapor 下 `scroll-x`/`scroll-y` 被忽略（编译告警 `Property 'scroll-y' is not supported on '<scroll-view>'`；HX 5.34 文档已标废弃，Vapor 列为 x）。统一改：

```html
<!-- ❌ 主线写法（21 处） -->
<scroll-view scroll-x="true" scroll-y="false">
<!-- ✅ vapor -->
<scroll-view direction="horizontal">
```

竖向用默认 `direction="vertical"`；回弹用 `bounces`。旧线落地见 vapor-tech-debt.md §9.3(c)（块级公式横滚）。

**2026-12-08 增补（官方兼容表里蒸汽为 x 的其它属性）**。把 HBuilderX 5.34 内置文档 `component/*.md` 的属性表按「VDOM 有版本号、Vapor 列为 x」过了一遍，业务代码实际命中的只有 `<slider>`；审计脚本已把这些属性并入 V07：

| 组件 | 蒸汽不支持的属性 | 蒸汽写法 |
|---|---|---|
| `slider` | `block-size`、`activeBackgroundColor`、`backgroundColor`、`foreColor`、`activeColor`、`block-color` | `thumb-class` / `track-active-class` / `track-class`（运行时声明为 externalClasses，类名写死在属性里，规则写在用它的页面/组件样式里） |
| `scroll-view` | `custom-nested-scroll`、`nested-scroll-child`、`@startnestedscroll/@nestedprescroll/@stopnestedscroll` | 无替代（Android 蒸汽不支持嵌套滚动协商） |
| `text` | `space`、`decode` | 已废弃 |
| `sticky-header` / `sticky-section` | `padding` | 无替代 |
| `swiper` | `indicator-color`、`indicator-active-color`（仅鸿蒙蒸汽为 x） | `indicator-style` / `indicator-active-style` |

slider 的双模写法（VDOM 属性留给非蒸汽构建，蒸汽走 class；样板 `subpackages/pages/im-meeting/im-meeting-detail.uvue`、`components/voice-note-player/voice-note-player.uvue`）：

```html
<slider
  <!-- #ifndef VUE3-VAPOR -->
  :block-size="12" activeColor="#17171a" backgroundColor="#ebe9f0"
  <!-- #endif -->
  <!-- #ifdef VUE3-VAPOR -->
  track-class="player__slider-track" track-active-class="player__slider-track-active" thumb-class="player__slider-thumb"
  <!-- #endif -->
/>
```

```scss
/* #ifdef VUE3-VAPOR */
.player__slider-track { background-color: #ebe9f0; }
.player__slider-track-active { background-color: #17171a; }
.player__slider-thumb { width: 12px; height: 12px; }
/* #endif */
```

这条不在最初 33 条里，是 12-08 逐条复核时从官方文档补出来的：业务代码 5 处 slider（会议回放、语音播放器两个、终端设备设置两个）都带 VDOM 的取值，蒸汽下属性被忽略、退回默认样式（滑块 28px、主题蓝）。滑块尺寸靠 class 覆盖的效果**待实机目检**。

#### V08 布尔属性默认值翻转（人工）

官方原文有两处：`app-vapor.md`「布尔属性规范化。scroll-view、swiper等部分组件布尔属性默认值从true改为false」；`uniappvsuniappx.md`「uni-app x 蒸汽模式的组件规范…所有布尔属性默认值都是false」。`vue/README.md` 的适配提示词第 12 条据此要求「不要依赖旧默认值，按页面实际需要显式补齐 true 或 false」。**官方没有公布明细清单。**

**2026-12-08 运行时实证**（HBuilderX 5.34 自带的 iOS 蒸汽基座框架 `launcher-x-vapor-ios-simulator/…/DCloudUniappRuntime.bundle/uni-app-x-framework-vapor.js`，内置组件的 props 定义带默认值）：

| 组件 | 默认值 | 结论 |
|---|---|---|
| `input` / `textarea` | `adjustPosition: true` | 与 VDOM 一致 |
| `video` | `controls / showProgress / showFullscreenBtn / showPlayBtn / showCenterPlayBtn / showLoading / enableProgressGesture / vslideGestureInFullscreen: true` | 与 VDOM 一致 |
| `page-container` | `overlay: true` | 一致 |
| `list-view` / `waterflow` | `bounces / showScrollbar / enableBackToTop: true` | 一致；`scroll-y` 属性不存在 |
| `swiper` | `disableBounce: false`；没有 `rebound` 属性 | 回弹默认开，与 VDOM 的 `rebound=true` 等效 |
| `scroll-view` | 原生元素（不在 JS 框架里），`scroll-x/y`、`rebound` 字符串在框架里不存在 | `bounces` / `show-scrollbar` 的默认值**没能从运行时确认** |

也就是说「所有布尔属性默认值都是 false」在 5.34 运行时里并不成立，真正变化的是被废弃的属性（V07）。文档默认值为 true 的属性（上表）不需要补显式绑定；主线 `<video>` 本来就逐端显式绑了 controls 系列，不受影响。Android 蒸汽框架在基座 apk 里是 V8 snapshot（`assets/uni-app-x-framework-vapor-arm64.snapshot`），读不出源码，以上按 iOS 框架为准、三端共用同一套组件定义。

仍需实机确认的只有一处：Android/iOS 蒸汽下 `<scroll-view>` 不写 `bounces` / `show-scrollbar` 时是否回弹、是否显示滚动条（业务里 `show-scrollbar` 基本都显式写了，`bounces` 多数吃默认值；两者都是视觉项）。确认前不批量补绑定，避免给 130 处 scroll-view 增加无依据的改动和后续合并冲突。

#### V09 list-view/list-item 复用约束

- `list-item` 的 `v-for` 必须带 `:key`，否则无法复用（编译为 view）。脚本自动检测（当前 HEAD/主线均 0 违规，合并后重扫）。
- list-item 与 list-view 必须同文件，包进另一组件不复用。
- 仅第一个带 `:key` 的 v-for 复用；同 list-view 下第 2 组起降级 view。
- 旧线经验：会话页最终弃用 list-view 改 scroll-view 手动窗口化（commit `f4b86245d`），新页面选型时先评估。

#### V10 uvue/纯 uts 禁原生 API

vapor 用 js 引擎驱动页面，uvue 页面与纯 uts 文件**不能** `import` `java.*`/`android.*`/`androidx.*`/`kotlin.*`，也不能直接用 `UTSAndroid`/`UTSiOS`；相关能力收敛进 uts 插件（`uni_modules/*/utssdk/app-android/` 内不受限；审计对任意路径下的 `utssdk/` 目录都按插件源码豁免，包括打包脚本里暂存、打包时再拷进 uni_modules 的云插件源码）。主线预扫 16 个文件命中（conversation-input、chat-view、utils/imPushClient.uts、utils/fileUploader.uts 等），是合并的最大改造面之一。旧线样板：下载进公共目录恢复时新增 `uni_modules/nuwax-android-downloads` 插件封装 MediaStore（commit `bc3c200f`）。

审计脚本的两条教训（2026-12-02）：

- import 路径在字符串里，脚本去注释时若同时抹空字符串，原生 import 检测就永远命中不了——第一轮各组「V10 归零」只覆盖了 `UTSAndroid` 调用，实际漏了 8 个文件 18 处 `android.*`/`androidx.*` import。现在匹配用保留字符串的副本。
- `#ifdef APP-ANDROID && !VUE3-VAPOR` 里的 `UTSAndroid` 是留给 VDOM 包的双模分支，不算违规（脚本按「Android 蒸汽包」求值条件编译后再判）。
- `UniElement.getAndroidView()` 在页面/纯 uts 里同样不可用：运行时抛 `TypeError: el.getAndroidView is not a function`（`utils/im/stageSwipeConfig.uts` 模拟器实证），不是编译期报错。脚本已把 `.getAndroidView(` 调用计入 V10；需要原生 View 的，把元素传进插件、在插件里取。

本轮下沉后的插件分工（页面只传 Element / 回调，`getAndroidView` 一律在插件内执行）：

| 插件 | 承接的原生能力 | 主要调用方 |
|---|---|---|
| `nuwax-android-permissions` | 运行时权限申请/设置页、软键盘 inset、touchSlop、Build 信息、输入框原生量测与 gravity | chat-view、conversation-input、resident-chat-shell、scan-launcher、voice-record-panel、imPushClient |
| `nuwax-android-downloads` | MediaStore/下载目录、APK 安装、content:// 探测、content URI 物化到缓存 | fileTree、fileUploader、chat-view |
| `nuwax-android-webview` | WebView textZoom、访问令牌预置、历史/标题/URL | appWebViewHistory、webviewTextZoom |
| `nuwax-android-device-env` | 蓝牙/定位开关、FCM 可用性、电池优化与后台限制、系统设置页 | androidBleEnvironment、pushBackgroundStatus |
| `nuwax-android-view` | EditText 行数/滚动条/纯选择菜单、主线程投递、原生滚动、ViewPager2 观察、绘制前锚定、会话视频全屏返回帧守卫 | chat-view、msg-select-copy-sheet、resident-chat-shell、imPrependAnchor、androidChatVideoLayout、androidNativePager |

第三方 uni_modules（mp-html、katex、lime-*、uni-scss 等）的违规不在改造范围，审计汇总里单列、不计入业务清零。

#### V11 组件模式与废弃组件

只支持 uts 标准模式组件（native-view）；兼容模式组件不再支持。早期废弃组件替换：`<uni-loading>` → 内置 `<loading>`；`<uni-popup>` → `<page-container>`。脚本检测标签（当前两分支均 0，防止合并 reintroduce）。

#### V12 manifest 三件套

```json
"uni-app-x": {
  "vapor": true,
  "styleIsolationVersion": "2",
  "vapor-render-target": "bytecode"
}
```

主线 `feat-2026.11` 的 manifest 是 `"uni-app-x" : {}`（空），合并时必须以 vapor 线为准。注意不要按普通 Vue Vapor 教程改 `main.uts`（迁移 skill 明确禁止）。

#### V13 条件编译 VUE3-VAPOR

同时兼容 VDOM 与 vapor 的插件/文件用 `// #ifdef VUE3-VAPOR`（及 `<!-- #ifdef (APP && VUE3-VAPOR) -->`）分支，参考官方 swiper 文档示例与 `uni_modules/uni-ai-x/sdk/proxy-web.uts` 的既有写法。人工检查：合并三方插件时核对是否带 vapor 分支。

#### V14 最低系统版本

Android 蒸汽要求 6.0+（minSdk 23）、默认 target 36（VDOM 为 5.0+/target 32，老原生插件不支持 target 36 会报错）；iOS 15+；鸿蒙 API 20+（6.0+）。另注意 vapor 页面生命周期差异：`onInit` 在鸿蒙 vapor 不支持（page.md 兼容表）。

#### V15 Web/小程序仍按 VDOM 运行

vapor 项目编译到 web/小程序仍以 VDOM 跑：H5 特有样式（`#ifdef H5` 里的关系选择器等）保留不删；App 端行为（V18 页面默认滚动、V07 direction）不要想当然套到 H5；合并评审时按端区分（vapor-mainline-sync-notes.md §三.2 的双轨架构注意点）。

#### V16 视图层编译为字节码

template/style 直接编译为字节码（`vapor-render-target:"bytecode"`，默认；机器码编译极慢不采用）。业务产物是 `www/app-service.js` + `bytes/*.bytes`，**不落 .kt**；两个推论：① 改任何样式后必须重新导资源（`make app-resource`）再验证，否则基于旧字节码误判；② Kotlin 侧无法引用业务组件类（vapor-tech-debt.md §8 的桥接死胡同根因）。

#### V17 无 Drawable → 禁 lime

vapor 未实现 `getDrawableContext`（官方 Element API TODO），lime 0.x 组件（l-button/l-checkbox/l-cascader/l-loading/l-icon…）渲染 watcher 直接崩，且 import 即触发 lime-icon 读 `icons.json` 崩溃。**业务代码禁止**出现 `<l-*>` 标签与 `lime-*` import；已有组件用原生 view+text+svg-icon+`:class` 状态替换（旧线已 de-lime：mcp-ask-question-card、acp-permission-card、new-conversation-set，commit 记录见 vapor-known-issues.md D1）。主线预扫发现合并会重新带回 3 个文件的 lime 引用，必须再执行 de-lime。lime v4（官方 vapor 兼容版）未公开源码，升级前维持禁令。

#### V18 页面默认可滚动

vapor App 端页面默认可滚动（与 web/小程序拉齐，HX 5.12+）：删除旧 VDOM 时代「`#ifndef` 条件编译把页面内容包一层 scroll-view」的写法（官方 page.md 明确会出编译告警）。需要禁止滚动时用 pages.json `disableScroll`。人工检查旧页面模板。

### B 组 · 旧 vapor 线已定规约

#### V19 SCSS 反嵌套执行细则（方法论）

R1 hoist 顶层单类（默认，模板零改动）/ R2 融合 amp 拍平（`&__x` 本就合规，仅整洁；子规则必须落在父规则之后，V36）/ R3 撞色 BEM 改名+改模板（唯一动模板的情形；改名后排在基础规则之后，V36）/ R4 `@keyframes` 原样保留（from/to 不是关系选择器）/ R5 `@media` 保留包裹内部再拍平 / R6 伪类逐文件登记（转条件类或接受丢弃）。**手动逐文件改，不上批量脚本**（历史上脚本改挂过 `@keyframes` 与 hoist 丢子选择器两个 bug）。每文件自检 4 条与 dart-sass 编译命令见 [vapor-scss-flatten-rules.md](vapor-scss-flatten-rules.md) §三。

#### V20 多行属性 v-if 不求值

`v-if="` 后换行再写条件，vapor 编译器不求值（分支整段不渲染、无报错）。radio/select 共用一个多行 `v-else-if` 会互相拖死，易误判为数据问题。修法：压成单行；或条件挪进 script 函数 `v-if="isRadioLike(field)"`。排查口诀见 vapor-known-issues.md C1。HEAD 上仍有 3 处残留（published-agent-list，疑似未触发路径），批量修复时一并清零。

#### V21 text 嵌套 text v-if

`<text>{{label}}<text v-if="required">*</text></text>` 在 vapor 下外层文本丢失。修法：内联表达式 `<text>{{ label }}{{ required ? '*' : '' }}</text>`，或拆成 view 下平级两个 text。⏳ 官方 5.34 release note 已有「text 嵌套 text 上使用 v-if/v-for 可能无法显示」的修复记录，**但 5.34 实机行为待复验**，规约仍以规避为准。主线预扫 4 文件 8 处（含 ai-msg），合并时统一改。

**v-for 形态（V21F，审计 info 级）**：`<text>` 里嵌 `<text v-for>` 渲染一段一段的行内富文本（链接/提及高亮的分段），是 uni-app x 里唯一能做行内接排的写法——拆成兄弟节点会丢行内换行语义，改 `<rich-text>` 又绑不了分段点击，没有等价改写。业务里 5 处（`chat-view.uvue`、`merge-forward-detail.uvue`、`im-chat-search.uvue`、`im-search.uvue`×2），依赖 5.34 的修复（#32539），**实机待复验**；官方原文修的正是 v-if/v-for 两种。

#### V22 薄壳页 flex:1

页面模板只有一个子组件（如 `<published-agent-list />`）时，vapor/APP 下组件 host 不带高度 → 塌成内容高。组件根类在 `#ifdef MP-WEIXIN || APP` 分支补 `flex: 1`（页面默认 flex column，flex 子项不依赖 host 高度）。样板：`published-agent-list.uvue`（vapor-tech-debt.md §9.2）。人工检查 pages.json 注册页里模板为单组件的页面。

#### V23 页面背景显式白

vapor 默认页背景非白，页根不写 `background-color` 就透灰。页面根显式 `background-color: #ffffff`（其它主 tab 均有，个别页漏）。人工检查；合并时对新增页面（V03 扫出的 144 文件里挑页面）逐个核对。

#### V24 web-view evalJS 元素级兜底

vapor 运行时 `createWebviewContext(id)` 返回的 context **没有 `evalJS` 方法**（`TypeError: this.webviewContext.evalJS is not a function`）；`@message`（web→宿主）方向正常。统一走「元素优先、context 回退」（`uni_modules/uni-ai-x/sdk/proxy-web.uts`，实跑验证 18/18）：

```uts
// #ifdef APP
// vapor 运行时缺口：context 没有 evalJS；元素级 evalJS 直连原生 WebView.evaluateJavascript
const webEl = uni.getElementById(this.webviewId) as UniWebViewElement | null
let dispatched = false
if (webEl != null) { try { webEl.evalJS(code); dispatched = true } catch (e1) { ... } }
if (dispatched == false && this.webviewContext != null) {
  this.webviewContext!.evalJS(code)  // 非 vapor（VDOM）回退
}
// #endif
```

脚本检测 `createWebviewContext(...).evalJS` 直接链式调用。合并主线对 agent-detail/proxy-web 的改动时，保留 vapor 侧结构（sync-notes §三.4）。

**2026-12-02 复验与修订（HBuilderX 5.34 标准基座，Android 蒸汽包）**：

- 缺口仍在：`typeof uni.createWebviewContext(...).evalJS === 'undefined'`，调用抛 `TypeError: context.evalJS is not a function`。模块 Kotlin 侧 `WebViewContextImpl.evalJS` 是存在的（反编译 `uni-web-view-release.aar`），缺的是 JS 代理对象上的方法。
- 上面的链式检测**不够**：主线代码几乎都是「先存 `ctx` 再 `ctx.evalJS(...)`」（常驻聊天壳 6 处、agent-detail 5 处、通用 webview / 外链 / 文件预览 / 商品详情各 1 处），脚本一直报 V24=0，实际蒸汽包里这些注入全部静默失效（离线 H5 的 `PAGE_READY` 因收不到 ACK 每秒重发，实测 24s 内 114 条）。现在脚本要求每个 `uni.createWebviewContext(` 的返回值都经 `ensureWebviewContextEvalJS(ById)` 包一层。
- 修法改为**集中补齐**而不是逐处改写：`utils/webviewContextShim.uts` 在蒸汽包里给 context 对象补一个 `evalJS`，转发到元素（元素在调用时才取，web-view 随 v-if 重建后仍指向新实例）；调用方照常 `ctx.evalJS(code)`，`@context-ready` 传给宿主的 context 也是补齐过的。元素来源：页面内 id 唯一时用 `ensureWebviewContextEvalJSById(ctx, id)`；同页多实例同 id（任务首页的常驻壳与预热容器）用容器内模板 ref 传取元素的函数。
- 实证：补齐后 `typeof` 为 `function`、调用不抛错，`PAGE_READY` 每个容器只发 1 次即停。
- 子代理在 agent-detail 里写的元素兜底用了不存在的 id `agent-detail-webview`（实际是 `offline-h5-webview`），蒸汽包里永远 `return false`——盲写的兜底要逐个核 id。

**2026-12-08 增补**：类型注解里 `WebviewContext` 的 `reload` / `back` / `forward` / `stop` / `loadData` / `getContentHeight` 与 `evalJS` 一样标「Android 蒸汽 x」，元素级 `UniWebViewElement` 的同名方法没有蒸汽限制。业务里 `ctx.reload()` 有两处（通用 webview 页、文件预览页的「刷新」，外层有 try/catch 兜到重设地址）。shim 现在把这四个无参方法一并补齐（缺才补），调用方不用改。

#### V25 reactive 数组元素属性修改不重渲染

`token.href = imageDataURL` 这类**直接改 reactive 数组元素属性**在 vapor bytecode 下不触发重渲染（下游 prop 永远停在旧值）。两个可靠出路：解析期就把值备好（列表赋值时带值）；或 `arr.splice(0, len, next)` 整体替换（vapor 唯一可靠触发方式）。样板：`uni-ai-msg-code.uvue` mermaid 回填（vapor-tech-debt.md §9.3(b)）。无法静态可靠检测 → 人工：合并后对「数组元素属性赋值」code review 一遍，重点 watch/回调里改元素属性的场景。

**2026-12-08 逐条复核的经验**（12.10 主线增量 453 个候选全过了一遍，真实风险 6 处，全是「头像 / 图标」这一类）：

- 主线 IM 的行刷新自己就有显式机制（整表重建 `copyRows`、窗口对象 `rowWindow / contactWindow` 整体赋值、`avatarRevision` 计数 → watch 里 `updateContactWindow(true)`），这些在蒸汽下闭环，不用动。
- 漏网的固定是两种写法：① 模板事件回传的行对象上直接改字段——`@error="handleIconError(item)"` 里 `item.icon = ""`；② 列表整体赋值**之后**在异步回调里回填——`resolveImAvatarDisplay(...).then(row.avatar = resolved)`。两处都没有后续刷新。
- 修法按仓库既有先例：单个事件补一句 `list.value = list.value.slice()`；多行异步回填用 50ms 合并的 `scheduleXxxRefresh()`（同 `im-contact-select` 的 `scheduleRowsRefresh`），卸载时 `clearTimeout`。
- 本轮修的 6 处：`connector-list-view`（图标失败回退）、`model-select-sheet`（供应商图标失败回退）、`team-list`（团队图标异步换链 + 失败回退）、`system-messages`（头像失败回退）、`todo-assignees`（三张候选表头像异步换链）。新页面 / 新组件合入时，重点看有没有沿用别的页面的「原位回填」姿势却没带刷新。

**2026-12-10 增补**（合入主线「IM 搜索」增量时发现同型漏网）：主线有一类页面靠「行取自 ref 数组（响应式代理实例），异步写回就会触发渲染」工作（`imAvatarDisplay` 接入姿势的注释），VDOM 上成立，蒸汽下 `@error` 里 `row.avatarFailed = true` 不重渲——图挂了以后 `<image>` 不卸载、字母兜底不出来。这次按两种形态全仓扫了一遍（`@error` 处理函数里给行参数写字段、`resolveImAvatarDisplay(...).then` 里给行字段赋值），补了 7 个文件：

- 单表的直接 `list.value = list.value.slice()`：`im-forward`、`im-add-buddy`、`quote-detail`（图片附件换链）
- 多张表的用 50ms 合并的 `scheduleAvatarRefresh()`（同 `todo-assignees`）：`im-create-group`、`add-buddy-sheet`（各四张表）、`im-search`（三张结果表 + 会话摘要映射，主线这次新写的）
- 表里嵌表的走页面已有的 `scheduleRowsRefresh()`：`im-new-partner`（记录行在 `dayGroups[i].rows` 里）

**检测**：`node scripts/vapor/find-image-row-writes.mjs`（可加 `--since <合并前蒸汽 tip>` 只看新增的写入行）。它按链路找——模板里 `<image @error="fn(row)">` → `fn` 函数体里给行参数写字段 → 函数体里要有刷新；`resolveImAvatarDisplay` / `resolveDisplayImageUrl` 的 `.then` 回调里给行字段写 `resolved` → 回调里要有刷新。有命中退出码 1。12-08 那轮没清到，是因为当时只按 `find-row-writes.mjs` 的候选逐条判「是不是 reactive 行」，没有按链路反查；以后两个脚本都跑。
- 清点工具：`node scripts/vapor/find-row-writes.mjs --since <合并前蒸汽 tip>` 把新增行里的成员赋值列出来、滤掉整体替换和刚构造的局部对象，剩下的人工按文件头的三步判定。

#### V26 iconfont 内联

组件里 `<text class="iconfont">{{ unicode }}</text>` 依赖全局 `.iconfont { font-family }` 透传，vapor isolated 下字体不进 → 空白/豆腐块。修法：`svg-icon.uvue` 的 `iconStyle` 内联 `font-family: iconfont`（内联不受隔离影响）+ defineOptions 双保险：

```uts
// vapor styleIsolation 2.0 不把全局 .iconfont{font-family} 透传进组件，内联保证命中字体
let style = "font-family: iconfont; font-size: " + sizeNum.value.toString() + "rpx;";
```

主线预扫 14 个组件命中（含 ai-msg、manual-component-bar 系列），合并时按 svg-icon 样板补内联。fallback：App.uvue onLaunch `uni.loadFontFace({ global: true, ... })`。

### C 组 · 本次固化 / 补充

#### V27 swiper-item 禁止 template v-for 包裹

`<template v-for>` 包 `<swiper-item>` 会断 vapor 的 provide/inject，swiper-item 拿不到父 swiper 上下文 → 启动期 `swiperItem.value.itemId` NPE ×4（真机日志定位，commit `4813f3610`）。v-for 直接上 swiper-item：

```html
<!-- ❌ -->
<template v-for="(category, index) in categories" :key="category.key">
  <swiper-item>...</swiper-item>
</template>
<!-- ✅ -->
<swiper-item v-for="(category, index) in categories" :key="category.key">...</swiper-item>
```

主线预扫：`published-agent-list`、`published-app-square` 共 5 处，合并时必须拆包。

#### V28 vapor 入口 Activity（华为角标）

vapor Android 离线打包入口 Activity 是 **`io.dcloud.uniappxv.UniAppActivity`**（VDOM 为 `io.dcloud.uniapp.UniAppActivity`）。`uniCloud-alipay/cloudfunctions/push-send/index.js` 的 `HW_LAUNCHER_ACTIVITY` 写错华为角标**整条不生效且不报错**：

```js
// ❌ 现网残留（HEAD 与主线均为 VDOM 值）
const HW_LAUNCHER_ACTIVITY = 'io.dcloud.uniapp.UniAppActivity'
// ✅ vapor 包
const HW_LAUNCHER_ACTIVITY = 'io.dcloud.uniappxv.UniAppActivity'
```

预扫命中 8 处：push-send 正式/测试云函数、tests/voip 夹具、backups 归档、`build_device_base.sh` 的 am start 提示、`uni_modules/nuwax-livekit/utssdk/app-android/AndroidManifest.xml`。修复范围以「正式链路」为准：push-send（两端云函数）必须改；tests 夹具同步；backups 归档不改；livekit 的 AndroidManifest 属插件打包产物，待验证（见 §④）。

#### V29 工具链：Java 17 / minSdk 23 / targetSdk 36

vapor 运行时 jar 是 JVM 17 字节码（`Cannot inline bytecode built with JVM target 17`），uts 插件 gradle 模块 `jvmTarget 17`（`scripts/packaging/android/inject_all_uts_modules.py` 已落地；12-10 主线把 `scripts/android-esp/` 整体挪到 `scripts/packaging/android/`，蒸汽侧在该脚本里的适配都跟过去了）；minSdk 23（Android 6.0+）、targetSdk 36（V14）。新插件入库时核对其 build.gradle 不被降到 17 以下；本地打包 JAVA_HOME 用 Android Studio JBR。

HBuilderX CLI 调试备注（5.34，2026-12-02；12-09 修订）：`cli launch app-android --project <已导入项目的绝对路径> --vaporRenderTarget bytecode --deviceId <序列号> --playground standard`。三条前提：

- **项目必须先导入**：`cli project open --path <绝对路径>`（路径会被规范化）；跑完 `cli project close --path <绝对路径>` 移出，模拟器上的应用照常运行。
- **`launch` 按字符串前缀解析 `--project`**：目录在主工作区路径下面（`…/nuwax-mobile-worktrees/…`）或目录名以 `nuwax-mobile` 开头时，即使自己已经导入，也会静默选中主工作区、按 VDOM 去编它（`base info` / `logcat` 是精确匹配，验不出来）。所以蒸汽 worktree 放在 `~/workspace/nuwax-vapor-worktrees/nuwax-vapor`。启动后几秒内用 `ps eww -p <编译进程 pid>` 核对 `UNI_INPUT_DIR`；停进程只按 PID，不要 `pkill -f uni.js`（会误伤别的会话的编译）。
- **看日志头两行**：必须是「项目 nuwax-vapor」「蒸汽模式」；出现「VDOM模式」就是编错了对象，立刻停。

全量编译约 5 分半（12-09：109 个页面，uts 插件在开发态也会编成 Kotlin 并拉 livekit / voip / uni-math / downloads 的三方依赖），第二次 28s。launch 后挂着的**差量编译（watch）在本工程两次都以 `编译器内存溢出`（node 堆 5GB OOM）收场**，改文件后不要指望热同步，停掉旧的 launch 重新全量跑。uts 插件新增导出函数后，增量链路报 `xxx is not exported by …uts-proxy` 且 `--cleanCache true` 清不掉，要手删 `unpackage/cache/vapor/uts_standard_android/app-android/uts/uni_modules/<插件>` 再编。

蒸汽下 `uiautomator dump` 的文本节点不带 text（全是 `android.view.View`），要用文字核界面时走本机 OCR（macOS Vision 读 `adb exec-out screencap` 的截图），只判白屏可以算像素颜色种类。

#### V30 web-view 本地 src 带长 query/hash 改传绝对路径

蒸汽模式的 `<web-view>` 由 `uni-web-view` 模块（`uts.sdk.modules.DCloudUniWebView`）实现，`loadUrl` 对非 `http(s)://` 的 src 整串调 `UTSAndroid.convert2AbsFullPath`：应用相对路径会拼到 www 根目录后做 `File.getCanonicalPath()`，query/hash 也成了文件名的一部分。离线 H5 的本地入口把 `accessToken`（JWT）放在 hash 里，超过 255 字节即抛 `java.io.IOException: File name too long`，`<web-view>` 根本不加载，容器 12s 后 `fallback phase=failed`。

反编译（5.34 蒸汽离线 SDK `app-runtime-release.aar`）确认：`convert2AbsFullPath` 对 `/storage/emulated/0`、`/data/user/0/<pkg>`、www 根开头的**绝对路径只做前缀透传**，不 canonicalize。因此只需在插件里把路径段转成绝对路径、query/hash 原样拼回：

```ts
// components/offline-h5-container/offline-h5-container.uvue（#ifdef APP-ANDROID && VUE3-VAPOR）
const resolved = resolveLocalWebViewSrc(session.documentUrl);   // /static/app/offline-h5/index.html?apiBase=…#…
if (resolved != null) source.value = resolved;                   // /storage/emulated/0/Android/data/<pkg>/apps/<appid>/www/static/app/offline-h5/index.html?apiBase=…#…
```

最终加载的 URL 与 VDOM 包完全一致（`file:///storage/…/index.html?…#…`），H5 协议不用改。同类写法（本地 html + query）以后统一经 `nuwax-android-webview.resolveLocalWebViewSrc`，不要直接把 `/static/…?…` 交给 `:src`。资源在 assets 的发行包根目录以 `/android_asset/` 开头，同样走透传分支，但本轮只在标准基座（外置存储资源）实证。

#### V31 :style 对象不写 undefined 值

蒸汽运行时对样式对象逐键校验，值为 `undefined` 的键会报 `invalid value`（`custom-nav-bar` 未传 `backgroundColor` 时每个页面都刷一条）。VDOM 下是静默忽略，所以主线上这种写法没人注意。修法是条件写入：

```ts
// ❌ backgroundColor: props.transparentBackground == true ? 'transparent' : props.backgroundColor
// ✅
const style: UTSJSONObject = {} as UTSJSONObject;
if (props.transparentBackground == true) style['backgroundColor'] = 'transparent';
else if (props.backgroundColor != null) style['backgroundColor'] = props.backgroundColor!;
```

#### V32 JSON.parse 会抛异常

蒸汽包里页面逻辑跑在 JS 引擎上，`JSON.parse('')`、`JSON.parse('不是 JSON')` 是抛 `SyntaxError` 的 JS 语义；即使外层有 try/catch 兜住，dev 运行时也会把这次异常打到控制台（登录链路有一条 `JSON.parse` SyntaxError 即此类噪声，属已捕获）。解析外部输入（storage、接口回包、WebView 消息）前先判空/判形，或包 try/catch 给默认值；审计脚本统计业务代码约 40 处裸 `JSON.parse`，抽查均有前置校验，新代码按此执行。

#### V33 元素级自定义事件不带 detail

蒸汽模式下用 `UniElement.addEventListener("message", cb)` 监听 uts 组件的自定义事件（实证场景：`<editor>` 内层 web-view 的 `message`），回调收到的 `event` 只有 `timeStamp / currentTarget / target / type / cancelable / bubbles`，**没有 `detail`**；照 VDOM 写法读 `event.detail.data` 每个事件抛一次 `TypeError: Cannot read properties of undefined (reading 'data')`（日志标签 `uniElement event callback`）。模板上的 `@message="fn"` 绑定不受影响（离线 H5 容器靠它收 `PAGE_READY`，正常）。

```ts
// components/conversation-input/conversation-input.uvue
// #ifdef APP-ANDROID && VUE3-VAPOR
if ((event as any)['detail'] == null) return;   // 判空后走别的通道
// #endif
const data = (event as UniWebViewMessageEvent).detail.data;
```

改法优先级：先找同一信息的其它通道（该例的编辑器布局本就随 `<editor>` 的 `input` 事件 `delta.__nuwaxComposer.layout` 送达，多行增长实测正常），元素级监听只做判空兜底；不要为了拿 detail 去改用轮询 evalJS。

#### V36 变体 / 状态规则必须排在基础规则之后（拍平后同优先级靠源序）

后代 `.a--x .b`、复合 `.b.x` 拍平成单类变体 `.b--x` 之后，选择器优先级从 (0,2,0) 掉到 (0,1,0)，和基础类 `.b` 一样。CSS 同优先级看源序：基础规则排在后面，变体里的同名声明就被盖掉——**不报错，审计与编译产物检查也看不出选择器有问题**，只是那段状态样式从来没生效过。

两种踩法（12-08 全仓清出 16 条声明、7 个文件）：

- **hoist 把子规则放到父规则前面**：主线 `.a { …; &--x { color: … } }`（`&--x` 在父块内部，编出来在父规则之后）。旧蒸汽线的反嵌套产出先吐子规则、再吐父规则，`.a--x` 就排到了 `.a` 前面。
- **后代选择器原位拍平**：主线 `.list--active .item-title {…}` 写在 `.item-title {…}` 前面，靠优先级取胜；拍平时在原位改成 `.item-title--active`，优先级没了、位置还是老的。本次 `im-meeting-room.uvue` 的 `.mr-audio-option--selected .mr-audio-option__label` 就是这么踩的。

规则：每拍平 / hoist 出一条变体或状态规则，看它声明的属性在基础规则里有没有同名声明（简写 `border` / `padding` / `background` 与长属性算同名），有就把变体规则挪到基础规则**之后**。状态类不按 BEM 命名（`xxx-active`、`switch-on`）同样适用。官方迁移 skill（`migrate-uniappx-vdom-to-vapor`）的原话：修改选择器时保持作用范围、优先级和状态样式，不能只删除祖先选择器。

检测：`node scripts/vapor/check-compiled-css.mjs`（dart-sass 按三端蒸汽目标真实编译后比对源序，命中即退出码 1；`--order-only` 只跑这一项）。两条关联：① 命名——`.a--x` / `.a__b--x` / `.a-active` 去掉后缀找基础类；② 模板——同一元素上 `:class` 里的条件类与 `class` 里的静态类。同一选择器重复定义时按「最后一次」比。脚本判不了的：类名由 script 函数拼出来且不带状态后缀的、基础类在别的文件（App.uvue / uni.scss）里的。

12-08 清出的 16 条（修复 = 把变体规则挪到基础规则之后，声明不动）：

| 文件 | 规则（属性） | 来源 |
|---|---|---|
| `subpackages/pages/chat-conversation-component/styles/index.scss` | `.scroll-to-bottom--show`（opacity / pointer-events）、`.msg-list-item--last`（padding-bottom） | 蒸汽线 hoist 造成：**「回到底部」按钮在蒸汽包上一直不显示** |
| `components/agent-intervention/acp-permission-card/acp-permission-card.uvue` | `.option-index-active`、`.option-index-text-active`、`.option-label-active`（color / background-color） | 蒸汽线 R3 原位拍平：权限卡选中态不生效 |
| `subpackages/pages/terminal/components/terminal-device-settings/terminal-device-settings.scss` | `.switch-on`（background-color）、`.tool-status-on`（color，模板已不用的死规则） | 蒸汽线 hoist 造成：语音播报开关轨道不变色 |
| `components/audio-transcript-player/audio-transcript-player.uvue` | `.atp__seg-text--active`（color） | 蒸汽线 R3 原位拍平（主线 `.atp__seg--active .atp__seg-text` 写在 `.atp__seg-text` 前面）：转写当前段文字不变色 |
| `subpackages/pages/im-meeting/im-meeting-room.uvue` | `.mr-badge--muted`、`.mr-badge__text--muted` | 主线同源：静音角标与主持人角标同色 |
| `pages/message/components/chat-view-styles/messages.scss` | `.chat-video__player--local`、`.chat-video__poster--local`（width / height） | 主线同源：本地行视频小卡尺寸 |
| `components/conversation-input/conversation-input.uvue` | `.input-card-bottom-text--space`（max-width） | 主线同源 |

「主线同源」的 7 条主线自己也是失效的（单类写法、顺序相同），蒸汽线修了；要不要回流主线由主线自己定（蒸汽改动默认不回流）。这些状态样式此前在蒸汽包上从未生效，实机回归时按 ④ 第 15 条逐个看。

#### V37 浮层里的 scroll-view 不开原生下拉刷新（蒸汽 Android）

**现象**（12-09 标准基座回归，Android 17 模拟器）：首页项目 / 任务抽屉里的列表滑不动，点行展开、左滑关闭、JS 的 `touchstart` / `touchmove` 都正常。

**条件**：`scroll-view` 开着 `refresher-enabled`，并且放在 `position: fixed` / z-index 覆盖层里。两个条件缺一个都没事——同一个包里通讯录、待办、系统消息这些页面级列表都开着下拉刷新，滑动正常；抽屉列表只把 `refresher-enabled` 关掉就能滑。

**原因**：蒸汽 Android 的触摸由页面根节点统一分发（先在 JS 侧做命中测试，再决定要不要转给原生视图）。运行时只把 `nativeView.androidView` 是 `UniNestedScrollView` 的元素当滚动容器；开了原生刷新后 scroll-view 的原生视图被刷新容器包了一层，认不出来，浮层里的手势就不再转给原生。反编译依据和没确认的部分见 `vapor-known-issues.md` H1。

**规约**：浮层里要下拉刷新的列表，Android 蒸汽分支关掉原生刷新（`refresher-enabled` 为 false），用列表自己的 `touchstart` / `touchmove` / `touchend` 判「在顶部 + 单指纵向下拉够距离」，松手后调原来的刷新入口。样板：`components/project-task-drawer/project-task-drawer.uvue` 的 `beginPullTrack` / `movePullTrack` / `endPullTrack`。其它平台的分支照旧用原生下拉刷新。

**检测**：人工。先清点 `grep -rn "refresher-enabled" --include='*.uvue' pages subpackages components`，逐个看这个 scroll-view 是不是在 fixed / z-index 覆盖层或 `page-container` 里。

#### V38 Android 蒸汽上不直接用 page-container 做弹层

**现象**（12-09 标准基座回归，Android 17 模拟器）：`uni-modal-popup` 打开后，面板经常不出来——只有蒙层、或什么都不出，点蒙层关不掉，返回键能关。干净进程里重复打开技能选择弹层 10 次，面板只出来 2 次；首页「+」菜单最轻，基本都能出来。

**原因**：官方 `page-container` 每次打开才动态创建 fixed 的弹出层（先在屏外，隔两帧加类滑进来），5.34 标准基座的 Android 蒸汽运行时上这一步不稳，内容越重越容易丢。业务侧 `open` → `beforeenter` → `enter` → `afterenter` 每次都正常触发，原生视图树里面板子树没挂上或被置成 GONE，没有任何异常日志。细节见 `vapor-known-issues.md` H2。

**规约**：弹层一律用 `components/uni-modal-popup`。它在 `APP-ANDROID && VUE3-VAPOR` 下是自绘覆盖层（常驻挂载的 fixed 全屏层 + 自绘蒙层 + 面板，只有蒙层做淡入淡出），其余平台仍是 `page-container`。新代码不要绕过它直接写 `<page-container>`（现存唯一一处是 `expert-quick-popup` 的 iOS 分支）。要自绘浮层时照项目抽屉 / 这里的做法：层常驻挂载、只切显隐，不要在打开的那一刻才创建 fixed 元素；面板不要挂动画（V39）。

**2026-12-10 补充（这条管到哪）**：实证出问题的是 `page-container` 那套「打开才创建 fixed 层、先摆在屏外、隔两帧加类滑入」的时序。业务里自己画的 fixed 浮层另有二十来处是 `v-if` 打开即建的（确认弹窗、扫码弹层、行菜单、消息页 / 智联录的「+」抽屉、会议页的「更多」和音频选择遮罩、群成员菜单、日程删除确认条、终端下单弹窗等），12-09 回归没有专门验它们，也没有看到失败——先不动，列入 ④ 第 23 条按清单目检。新合进来的自绘浮层按规约处理：12-10 主线在会议首页加的录音层（`im-meeting-home` 的 `.mh-voice`，`v-if` 创建、内容是整块 `voice-record-panel`）在蒸汽 Android 分支改成常驻层 `v-show` + 面板下一帧再建（同 `uni-modal-popup` 的顺序），其余平台保持主线的 `v-if`；待自定义基座验证（④ 第 21 条）。

**检测**：人工。`grep -rn "<page-container" --include='*.uvue' pages subpackages components | grep -v components/uni-modal-popup/` 应只剩 `expert-quick-popup` 的 iOS 分支。

#### V39 自绘浮层的面板不挂 transition / animation（蒸汽 Android）

**现象**（12-09 标准基座回归，Android 17 模拟器）：`uni-modal-popup` 换成自绘层之后，面板上只要跑过一次 CSS `transition`，这个弹层关掉再打开就点不到——点面板里的菜单项被当成点了空白；面板上的 `transform` 位移、`opacity` 淡入都一样。换成关键帧 `animation`，再打开能点了，但同一个弹层开合几次后面板不再绘制（视图树里 VISIBLE、位置正确，就是不画），这个实例之后也恢复不了。对照实验表见 `vapor-known-issues.md` H3。

**规约**：浮层里要能点的那棵子树的根节点（面板）不挂 `transition` / `animation`，也不要在它上面改 `transform` / `opacity`。淡入淡出放在没有交互的蒙层上。项目 / 任务抽屉（`components/project-task-drawer`）的面板用行内 `transform` + `transition` 做跟手，目前实测没出问题，动它时要回归「关掉再打开后还能不能点」。

（12-09 记的「业务里自己画的浮层只有抽屉一处」写少了：12-10 清点全仓有 65 处 fixed 元素，其中带交互的自绘浮层约 20 处，见 V38 的补充。这些浮层自己的规则里都没有 `transition` / `animation`，带动画的只有抽屉面板。）

**检测**：人工。`grep -rnE "position: fixed" --include='*.uvue' pages subpackages components` 找出浮层，看它们的面板 / 面板的行内样式上有没有 `transition` / `animation` / `transform`。

#### V40 盖在浮层上的弹层要显式抬高 z-index（蒸汽 Android）

**背景**：主线上弹层是 `page-container`（原生层），天然盖住页面里的一切，包括首页 / 发现页的项目任务抽屉（`position: fixed; z-index: 999`）。所以主线让抽屉侧边栏的「专家 / 技能」弹层开在抽屉打开期间（抽屉要等弹层关闭才收），不写 z-index。

**问题**：蒸汽 Android 上 `uni-modal-popup` 换成自绘覆盖层（V38）之后，弹层和抽屉在同一个层叠上下文里，默认 `z-index` 都是 999——谁在上面只看挂载先后，运行时实际怎么排没有实证。

**规约**：要盖在抽屉或别的 fixed 浮层上的弹层，调用处显式给更高的 `z-index`（`uni-modal-popup` 有 `zIndex` prop；中间包了一层的弹层组件要把 prop 透出来）。`expert-select-sheet` / `skill-select-sheet` 已加 `zIndex` prop（默认 999，其它平台行为不变），抽屉里在 `APP-ANDROID && VUE3-VAPOR` 分支传 1000（与 `confirm-modal` 等居中弹窗同级）。vapor 之外的平台不需要，用条件编译隔离。

**检测**：人工。合并主线时找「某个浮层开着的时候又打开 `uni-modal-popup`」的新写法，看被盖的浮层 z-index 是多少、弹层有没有显式传更高的值。

### D 组 · 官方兼容表里「VDOM 可用、蒸汽为 x」

#### V34 flatten 拍平元素限制

`flatten` 是蒸汽新增的属性（只有 `view` / `text` / `image` 支持，初始化属性、不能动态改；单根节点是这三者的自定义组件会把它透传给根节点）。拍平 = 不创建独立元素、直接画在父级上。`css/README.md`「不支持拍平的 CSS 属性」总表和 `component/common.md#flatten` 列的限制**只针对拍平元素**：`z-index`、`pointer-events`、`visibility`、`background-image`、`background-clip`、`text-decoration`、`lines`、`overflow`（Android）、`animation` / `transition`（鸿蒙）在总表里都是 x，很容易被读成「蒸汽里全面不支持」——不是，release note 里蒸汽模式修 `z-index`、`pointer-events` 的条目一直在发，非拍平元素照常可用。

限制（官方原文整理）：

- 拍平元素收不到事件（click / touch）；不支持截图 `takeSnapshot`。
- 样式：`z-index`、`background-image`、`background-clip`、`pointer-events` 不支持；`box-shadow` 不支持 `inset` 与 spread；`position: fixed` 时盖不住其它非 fixed 元素；`transition` 对渲染类属性（如 `background-color`）不过渡；`visibility: hidden` 在 Android / iOS 上子元素不一定跟着隐藏，鸿蒙不支持。
- `view` 拍平后：有子元素时 `transform`、`overflow`、`display`、`opacity` 对**非拍平**子元素不生效；`hover-*` 属性无效。
- `text` 拍平后：`hover-*`、`user-select`、`selectable` 无效。
- `image` 拍平后：gif / webp 动画只显示第一帧。

本仓业务里带 `flatten` 的只有两处文件、5 个元素（8 月旧蒸汽线 `3749a6f54` 加的，主线上没有）：`system-messages` 的发送人 / 时间两个 `<text>`（只有 color / font-size / margin，没问题）；`chat-conversation-component` 附件卡片文件信息块的 `<view>` + 两个 `<text>`——文件名和大小靠 `lines: 1` + `overflow: hidden` 做单行省略，拍平下 `lines` 不支持、Android 上 `overflow` 也不支持，长文件名会折行顶破卡片。已去掉这三个 `flatten`（改回主线写法，不留差异）。要不要为了性能换一种截断方式再拍平，等实机看过再说。

审计按近似规则判：带 `flatten` 的元素上有事件绑定、`hover-*` / `selectable` / `user-select`，或其静态类名的声明（本文件 style + 一层 `@import`，条件编译按蒸汽包求值）里出现上列属性即报；view 只在含非拍平子元素时才报后一组。`transition` 与 `box-shadow` 的 spread 判不了，人工看。

#### V35 官方兼容表蒸汽为 x 的 API / 钩子 / 字段（人工对账）

官方对每个 API / 方法 / 字段 / 属性都有兼容性标注，蒸汽不支持的标 `x`。两条来源都在本机 HBuilderX 里，版本跟着 HX 走：

1. 内置文档的兼容性表：列形态 `Android(Vapor) | iOS(Vapor) | HarmonyOS(Vapor)`，单元格形态 `Android(Vapor): x`。5.34 下 css 79 行、component 61、api 93、vue 29、page 16、collocation 15、uts 306（`UTSActivityCallback`，即 V10）。
2. 类型声明的 `@uniPlatform` 注解：`unixVer` 是 VDOM 版本、`unixVaporVer` 是蒸汽版本（`x` = 不支持、缺省 = 没有单独限制）。5.34 下 146 个注解块：DrawableContext 与 `IUniElement` 的 DOM 操作（V17 / 本组）、`uni.getPerformance`、`uni.createWorker`、`uni.createEditorContextAsync`、鸿蒙蒸汽的 tabBar / navigationBar / 下拉刷新 API、页面钩子参数等。

清点命令：`node scripts/vapor/doc-vapor-x.mjs`（总数）、`--list <关键字>`（明细）、`--usage`（拿业务代码可能用到的那部分对账，每条带处置结论）。

**判定口径**（三条，缺一条就会误判）：

- 先看它是不是「只在拍平元素上不支持」（V34）。
- **文档标 x 不等于运行时没有**。`uni.createEditorContextAsync` 文档与类型注解都写 Android / iOS 蒸汽 x，但 5.34 iOS 蒸汽运行时里有完整实现（`id` / `component` / `success` / `fail` / `complete` 全都走）；会话输入框靠它拿 editor 上下文，按文档判就是「输入框不可用」，实际不是。拿不到运行时的（Android 是 V8 snapshot）才按文档登记待实机复验。
- 没有替代写法的登记为**平台限制**，写进同步记录的待验证清单，不硬改。

**2026-12-08 对账结论**（业务代码 864 个文件，`--usage` 命中 101 处，逐条看过）：

| 条目 | 业务使用 | 结论 |
|---|---|---|
| `defineMixin` + `app.mixin` | `main.uts` 诊断打点 | 已改 `uni.onAppRoute`（V02） |
| `WebviewContext.reload` 等 | 2 处 | shim 补齐（V24） |
| `onResize` 的 `size.*`（鸿蒙蒸汽 x） | 12 处注册，只有 `login-form` 读字段 | 已改取不到时回读 `uni.getWindowInfo()` |
| `UniElement` DOM 操作、`getAttribute` / `setAttribute`、`updateStyle`、`innerHTML` | 命中都在 evalJS 注入的网页脚本或 `#ifdef H5` 的 `document` 里；`updateStyle` 只在 iOS 分支 | 无真实使用 |
| `keep-alive`、`v-memo`、渲染函数、`v-html`、`uni.getPerformance`、`createWorker` | 0（命中的是「push keepalive」服务名、注释） | — |
| `uni.createEditorContextAsync`（Android / iOS 蒸汽 x） | 会话输入框 + 鸿蒙 editor | iOS 运行时有实现，照常用；Android 蒸汽待实机复验（**输入框主链路，优先级最高**） |
| tabBar 动态 API（鸿蒙蒸汽 x）：`setTabBarBadge` / `removeTabBarBadge` / `hideTabBar` / `showTabBar` / `setTabBarItem` | 14 处（消息 tab 未读角标、弹层打开时藏底栏、切语言改文案） | 无替代，**鸿蒙蒸汽平台限制** |
| `UniElement.focus()` / `blur()`（鸿蒙蒸汽 x） | 聊天输入框、搜索页等十几处程序化聚焦 | 无替代，**鸿蒙蒸汽待实机确认** |
| 小程序专属页面钩子 `onShareAppMessage` / `onAddToFavorites` / `onShareTimeline` | 13 处 | Android / iOS 的 VDOM 也是 x，App 上一直是空注册，照常保留 |
| `onTabItemTap` 的参数（鸿蒙蒸汽 x） | 1 处，回调不取参 | 无影响 |
| `image` 的 `lazy-load`（鸿蒙蒸汽 x） | 1 处 | 鸿蒙蒸汽不懒加载，可接受 |
| `video` 的 `title` 等（鸿蒙蒸汽 x） | `title` 在 `#ifdef APP-HARMONY` 分支 | 鸿蒙蒸汽全屏无标题，可接受；`show-*` 系列只在 Android 分支绑 |
| `scroll-view` 嵌套滚动属性、`list-view.associative-container`、slider 六个属性、`text` 的 `space` / `decode` | 见 V07 增补 | V07 |
| pages.json tabBar 的 `spacing`（Android 蒸汽 x） | `"spacing": "0px"`（底栏无图标） | 待实机看 Android 蒸汽底栏文字位置 |

这张表里真正需要产品决策的是鸿蒙：tabBar 角标 / 藏底栏 / 程序化聚焦 / CSS 动画与过渡（`animation*`、`transition*` 鸿蒙蒸汽全 x）在鸿蒙蒸汽上都不可用。Android / iOS 蒸汽的缺口只有 `createEditorContextAsync` 一项待复验。

---

## ③ 本次批量修复的执行顺序

合并冲突解决后，按依赖顺序一次跑完（避免来回改）：

1. **V12 manifest 三件套**（先决条件，没开 vapor 其它验证无意义；以 vapor 侧 manifest 为准）。
2. **V28 push-send 入口 Activity** + 云函数部署（独立于 App 端，可并行；上线后要真机验证华为角标）。
3. **V01/V02 选项式与 mixin**（不先转组合式，编译期直接报错，后面的样式修复无法编译验证）：主线 App.uvue、agent-intervention 三卡、uni-icons/lime-button 三方。
4. **V10 原生 API 下沉 uts 插件**（16 个文件，改造量最大；先做否则页面跑不起来）。
5. **V17 de-lime**（3 个文件重新引回 lime，运行时崩溃级，优先于样式）。
6. **V27 swiper-item 拆包**（启动期 NPE 级）。
7. **V20/V21 模板写法**（多行 v-if、嵌套 text v-if：不渲染/丢文本，属功能性损坏）。
8. **V24 evalJS 兜底结构**：合并 agent-detail/proxy-web 改动时保留 vapor 侧「元素优先」结构（冲突时以 vapor 侧结构为准、主线侧功能为准）。
9. **V03/V04/V19 SCSS 反嵌套**（量大：业务 126 文件后代 + 51 文件复合；按报障驱动优先 → 手动逐文件 R1–R6 → 每文件 dart-sass 自检）。
10. **V05 伪类分诊**：`:last-child`/`:focus-within` 等功能性的转状态类；`:hover`/`:active` 登记为接受丢弃。
11. **V06/V26 defineOptions 与 iconfont 内联**（27 + 14 个组件，批量补丁；App.uvue 与纯模板组件跳过）。
12. **V07 direction 改写**（21 处）。
13. **V22/V23 薄壳页与页面背景**（人工走查新页面清单）。
14. **审计为 0 不等于适配完**：审计覆盖不到的规则（V06 的页面类透传、V08、V18、V22/V23、V25、V30–V33）和近似规则要逐条人工过主线增量；自动检测的规则再做一遍独立复核（不共用审计的实现）：
    - `node scripts/vapor/check-compiled-css.mjs --values`：dart-sass 真实编译全部业务样式后判选择器（抓 mixin / @include 生成的后代选择器这类源码扫描的盲区），并比对变体 / 状态规则与基础规则的源序（V36）。
    - 类名对账：合并结果里「模板在用、主线有规则、蒸汽编译产物里没有」的类名（vapor-mainline-sync-notes.md §六 的做法，上次 `.mr-more-row` 就是这样丢的）；主线 App 产物里的功能性伪类规则（`:last-child` 等）逐条确认蒸汽侧有状态类替代。
    - `node scripts/vapor/find-row-writes.mjs --since <合并前蒸汽 tip>` 清点 V25 候选后人工判定（量超过百条可以按目录切给只读子代理并行过，再逐条回查子代理报的风险点）；再跑 `node scripts/vapor/find-image-row-writes.mjs --since <合并前蒸汽 tip>`，图片事件 / 异步换链这两条链路上的行字段写必须带整表刷新（退出码 1 就是要改）。
    - `node scripts/vapor/doc-vapor-x.mjs --usage`：官方兼容表 + 类型注解里「VDOM 可用、蒸汽为 x」的条目对业务代码（V35）。命中里有注入脚本字符串、H5 分支的噪声，按 V35 小节的口径逐条定性；拿得到运行时的先拿运行时核实。
    - 带平台分支的新写法重点看两处：`main.uts` 有没有新的全局注册（V02，12-08 的 `app.mixin` 就是这里漏的）；带 `flatten` 的元素有没有新增（V34）。
    - 合并交互造成的断引用：`node scripts/vapor/merge-ref-check.mjs --pre <合并前蒸汽 tip> --main <主线 tip>`。不编译，整工程用 TypeScript 只收「找不到名字 / 模块没有这个导出 / 找不到模块」，再把模板里的标识符对 `<script setup>` 顶层绑定对账；新增 =（合并结果 − 合并前蒸汽）− 主线，有新增即退出码 1（12-10 新增；拿这轮自己的适配改动做过反向验证，能抓到）。
    - 主线挪了目录（`git diff --name-status` 里的 `R`）：蒸汽侧在旧路径上的适配要逐对核对跟到了新路径——「合并基 → 合并前蒸汽 tip」在旧路径上的新增行，新路径文件里要都在；删除行不能复活。`port-check.mjs` 只认 `.uts/.uvue/.scss/.ts`，shell / python 脚本另做（12-10：`scripts/android-esp/*` → `scripts/packaging/android/*` 8 对，缺失 0 / 复活 0）。搬完再全仓 grep 旧路径，蒸汽自己的文档和脚本里的引用跟着改。
    - 重构 / 拆分类合并（主线把一个文件拆成多个，冲突数会骗人——被拆走的脚本 / 样式带走的是主线版本，蒸汽适配全在「没冲突」的新文件里）：`node scripts/vapor/port-check.mjs <上次合并点> <合并前蒸汽 tip> --in <适配落地的新目录,...> -- <旧文件>`，旧适配 patch 逐行核对到「新增行缺失 0 / 删除行复活 0」才算搬全；再拿主线新模块与蒸汽模块做一次标识符计数差，差值应当恰好是适配本身。主线自己在合并冲突解决里写出的新函数（两边历史版本都没有）另列出来过一遍规则。
15. 全部完成后：`make app-resource` 重导资源（V16），`pnpm uni:build` 编译核对「Invalid selector」归零，再跑本脚本 `--worktree --summary` 复扫，单测用 `scripts/vapor/vitest-diff.mjs` 对主线 tip / 合并前蒸汽 tip 两个基线做差（新增失败 0），最后按 vapor-mainline-sync-notes.md §四回归。

不建议：跳过 3/4 直接改样式（无法编译验证）；用脚本批量改 SCSS（V19 明确禁止）。

---

## ④ 待验证清单（批量修复前先跑一轮确认）

1. **V08 布尔属性明细**：12-08 已从 5.34 运行时读到 JS 定义组件的默认值（见 V08 小节，与 VDOM 一致）。scroll-view（原生元素）的 `bounces` / `show-scrollbar`：12-09 模拟器上看了系统消息页（scroll-view 不带这两个属性）——滚动时出滚动条、停手后自动隐藏，顶部没有回弹位移；只是目检，最终包上没有复看。
2. **V20 多行 v-if**：5.34 下复验是否已修（官方无修复记录，按规约仍压单行）。
3. **V21 text 嵌套 text**：5.34 release note 已记修复（`#32539`），复验后可降级该规约；v-for 形态（V21F，业务 5 处分段富文本）没有等价改写，只能靠这次复验。
4. **V28 livekit 插件 AndroidManifest**：确认 uts 插件自带 manifest 的 activity class 在 vapor 打包链路是否被 `configure_app.py` 覆盖，决定是否纳入修复范围。
5. **V05 `:focus-within` 5.34 行为**：确认仍丢弃（旧线 5.23 验证过）；若官方已支持则登录页可回退部分状态类。
6. **V17 lime v4**：上游若公开 vapor 兼容版源码，重评禁令。
7. **uni-icons / uni-scss 三方件**：确认新版是否支持样式隔离 2.0 与 vapor（官方建议选支持的组件版本）。
8. **鸿蒙 vapor**：本线未做实机验证（历史只做 Android/iOS）；合并引入的 harmony 分支差异需单独验证 V12/V14，平台限制见第 10 条。
9. **V30 发行包**：资源进 assets 后 www 根变为 `/android_asset/apps/<appid>/www/`，按反编译应同样走透传；打出自定义基座后复验离线 H5。
10. **鸿蒙蒸汽的平台限制**（V35 对账结论）：tabBar 角标 / 藏底栏 / 切语言文案、`UniElement.focus()` 程序化聚焦、CSS `animation*` / `transition*` 在鸿蒙蒸汽都不支持。要不要让鸿蒙上蒸汽是产品决策；上之前先在鸿蒙蒸汽基座把这几项各验一遍。
11. ✅ **Android 蒸汽 `createEditorContextAsync`**（文档与类型注解标 x，iOS 运行时有实现）：12-09 标准蒸汽基座上会话输入框链路实测正常（发送、草稿、高度联动）。
12. **slider 改 class 定制后的滑块尺寸**（V07 增补）：`thumb-class` 能否把滑块压到 12 / 14 / 16px，实机目检。
13. ✅ **Android 蒸汽 tabBar `spacing`**（类型注解标 x）：12-09 模拟器上底栏文字垂直居中，四个 tab 位置正常。
14. **标准基座跑不了原生插件链路**：voip / livekit / esp / pay 相关验证必须用自定义基座（见 V29 工具链）。标准调试基座不带插件的三方 AAR：12-09 之前登录后会被 `NoClassDefFoundError` 3s 杀进程（voip），HBuilderX 同步重启应用后任意 Activity 一停也必崩（Android 17 没有 `-CC` 伴生类）。现在已按 `vapor-known-issues.md` G1 / G2 做了降级（voip 三个 Telecom 入口探测 + 协程兜底、公式渲染 QuickJS 后端能接住 Error、voip / livekit 的 `ActivityLifecycleCallbacks` 补空覆写；清点用 `scripts/vapor/standard-base-missing-classes.mjs`），自定义基座行为不变。已实测：启动 → 隐私弹窗 → 登录页，回桌面 / 回应用 / 熄屏亮屏三轮不崩。✅ 12-09 真登录后复验：登录那一刻不再被杀，登录态下 Activity 销毁重建、回桌面拉起、熄屏亮屏、冷启动都正常。标准基座上通话 / 会议 / ESP 配网仍不可用；基座自身还引用着 250 个 `-CC` / `-EL` 类型，走到 androidx.camera 等路径仍会崩。Android 17 的 16KB 镜像会对标准基座弹系统兼容提示，点掉即可。
15. **V36 修复的状态样式**（此前在蒸汽包上从未生效，12-08 才排到基础规则之后）：AI 会话「回到底部」浮钮显隐与点击、权限卡选中态、终端设备设置的语音播报开关、转写当前段文字颜色、会中静音角标配色、发送中视频小卡尺寸、最后一条消息的下间距——拿到蒸汽基座后逐个目检。
16. **chat-view 拆分后的门面写法在蒸汽下的响应式**：`<script setup>` 里 `const titleName = chat.session.titleName` 这类「从类实例取出的 ref」在编译产物里走 `_ctx.titleName`（proxyRefs 解包），按 5.34 蒸汽编译器源码判断可用；✅ 12-09 标准基座上登录后实测：会话页首屏与输入框绑定正常。
18. **弹层（V38 / V39）**：12-09 中间版本上「+」菜单、技能、专家、连接器、资料库弹层各开关 10 次全过，蒙层点击、面板内点击不误关、弹层内列表滚动正常。**待验证**：最终版（面板不做动画）的首页弹层 ×10、下滑关闭、居中弹窗、左右抽屉——验到一半登录态被同账号互踢下线，只来得及在登录页的语言弹层上验首次打开 / 再打开可点、蒙层可关、连续打开 15 次可见。
19. **消息列表 / 发现页的下拉入口**：12-09 标准基座上**阻塞**——`NuwaxPullAction: attach failed`，标准基座缺 `com.scwang.smart.refresh.layout.SmartRefreshLayout`，下拉刷新挂不上；要自定义基座才能验。
20. **抽屉侧边栏的「专家 / 技能」快捷入口**（12-10 主线新功能，首页与发现页都有）：蒸汽 Android 上弹层要盖在打开着的抽屉上面（V40，显式 z-index 1000）；选中或关闭后抽屉收起，订购弹窗在抽屉收起后打开。同时看抽屉组件新的单根包裹（主线为 H5 的 `querySelf` 加了 `drawer-root`，App 上是个零高度的普通 view）不影响抽屉的定位和点击。12-10 只做了静态处理，没上模拟器。
21. **会议首页录音层**（12-10 主线新功能）：蒸汽 Android 改成常驻层 + 下一帧建面板（V38），要看面板能开、能关、返回键先收层、再打开正常；录音引擎是原生插件，要自定义基座。
22. **头像失败回退与异步换链在蒸汽下重渲**（V25，12-10 补的 7 个文件）：IM 搜索、转发、添加伙伴、建群、伙伴页、引用详情、加伙伴弹层——受保护头像 `/api/f/` 直连失败后切到字母 / 渐变兜底，换链成功后显示真图。
23. **自绘 fixed 浮层逐个目检**（12-10 清点，约 20 处 `v-if` 打开即建，见 V38 的补充）：都按「打开出得来、里面点得到、关得掉、关掉再打开还正常」看，出问题的按 V38 的做法改常驻层。

17. **编译日志里 15 条 `[plugin:uni:app-uvue-css] ERROR`（取值不支持，不挡编译）**：`max-width` / `max-height` / `min-width` 的百分比、`height: 50vh`、`align-items: baseline`、`word-break: break-word`、`max-height: none`，清单见 sync-notes §六。主工作区 VDOM 编译报的是同一批，声明在两代渲染器都被丢弃，属于主线同源；怎么替换（去掉、换 px、换布局）由主线定，蒸汽侧先不改。`check-compiled-css.mjs --values` 只把这类列为参考，不算失败。

---

## 附：审计脚本用法与两分支扫描对比

```bash
# 审计某个 git ref（默认 HEAD）
node scripts/vapor/audit-vapor-rules.mjs --ref feat-2026.11 --summary --json /tmp/audit.json
# 审计工作区
node scripts/vapor/audit-vapor-rules.mjs --worktree
# 按规则分工 / 过滤
node scripts/vapor/audit-vapor-rules.mjs --worktree --only V03,V04 --summary
node scripts/vapor/audit-vapor-rules.mjs --worktree --ignore V05   # V05 的 :hover/:active 残留属接受丢弃
# 范围与明细
node scripts/vapor/audit-vapor-rules.mjs --ref feat-2026.11 --paths 'pages/**,components/**'
```

退出码：有 error 级违规 → 1（warn 级默认不影响；`--strict` 时也 → 1）。

配套的独立复核脚本（与审计脚本不共用实现，用法见各自文件头）：

| 脚本 | 作用 | 退出码 |
|---|---|---|
| `check-compiled-css.mjs` | dart-sass 真实编译业务样式后判选择器（V03/V04/V05 的编译产物口径）；`--values` 附带取值约束与同名选择器重复定义 | 编译失败或非单类选择器 → 1 |
| `find-row-writes.mjs` | 清点 V25 候选（`X.y = …` 形态的成员赋值，`--since <ref>` 只看新增行） | 恒 0（清点工具） |
| `find-image-row-writes.mjs` | V25 链路检测：`<image @error>` 处理函数、异步换链 `.then` 回调里给行字段写，后面必须跟整表刷新 | 有命中 → 1 |
| `vitest-diff.mjs` | 两份 vitest JSON 做差（单测三基线） | 相对基线有新增失败 → 1 |
| `doc-vapor-x.mjs` | 官方兼容表 + 类型注解里「VDOM 可用、蒸汽为 x」的条目清点（V35）；`--usage` 拿业务代码对账 | 恒 0（清点工具） |
| `merge-ref-check.mjs` | 合并后的引用对账：找不到名字 / 模块没有这个导出 / 模板未绑定标识符，三棵树做差只留合并新增的 | 有新增断引用 → 1 |

**2026-12-02 实测对比**（同一脚本，文件集：.uvue/.uts/.scss + manifest/pages.json + 工程文件）：

| 规则 | HEAD（旧 vapor 线）合计 | 其中业务代码 | feat-2026.11（主线）合计 | 其中业务代码 |
|---|---|---|---|---|
| V01 | 1（三方） | 0 | 7 | 4 |
| V02 | 2（三方） | 0 | 2 | 0 |
| V03 | 504 | 8 文件 | 2354 | 126 文件 |
| V04 | 40 | 0 文件 | 227 | 51 文件 |
| V05 | 493 | 30 文件（多为接受丢弃） | 522 | 45 文件 |
| V06（warn） | 1 | 1 | 27 | 27 |
| V07 | 8 | 8 | 21 | 17 |
| V10 | 4 | 4 | 16 | 15 |
| V12 | 0 | — | 2 | manifest 为空 |
| V17 | 0 | 0 | 11 | 3 文件 |
| V20 | 3 | 1 文件 | 3 | 3 文件 |
| V21 | 0 | 0 | 8 | 4 文件 |
| V26（warn） | 0 | 0 | 14 | 14 |
| V27 | 0 | 0 | 5 | 2 文件 |
| V28 | 1（push-send） | 1 | 8 | 5（另有 backups 归档 2、tests 2） |
| **总计** | **1057（error 1056 / warn 1）** | | **3227（error 3186 / warn 41）** | |

对比结论：HEAD 的业务残留与旧线交接文档一致（后代/复合基本清完，残差=伪类接受丢弃 + 三方 uni_modules），证明检测有效；主线三个月新增代码把 V03×4.7、V04 全量、V06/V26/V21/V27 重新引入，且 manifest 为空 —— 批量修复面即上表主线列。
