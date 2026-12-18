# App 位置详情的本地 Vue 地图

Android、iOS、HarmonyOS 在聊天列表沿用静态预览。点击位置卡片后，`subpackages/pages/im-location/im-location.uvue` 在独立页面挂载一个 WebView，加载随 App 打包的 `static/app/im-location/index.html`。H5 和小程序沿用原来的打开方式。

## 运行与打包

- 使用常规 `pnpm offline-h5:prepare` 或项目 HBuilderX CLI 封装时，预处理会从 HBuilderX 的 uniapp-cli-vite 插件复制 Vue 运行时及许可证。直接从 IDE 运行前先执行 `node scripts/prepare-im-location.mjs`。自定义安装目录用 `HX_APP_ROOT` 指向包含 plugins 的目录。
- 开发环境「我的 → 消息卡片演示 → 位置」。点击陆肖，选择「模拟三人共享」，观察三枚头像持续移动，再平移、按钮缩放、回中并切回单点。验收需同时看到道路、地名与对应点位。入口加载成功不能证明瓦片正常。
- 地图 HTML、脚本和 Vue 随包分发，底图仍需联网。排查包内容时核对 index.html、map.js、vue.runtime.global.prod.js 和 vue.LICENSE。

## 数据流

1. `utils/im/imLocationPreview.uts` 保存一次性快照，页面路由只传编号。消费、跳转失败、超时 10 秒或 IM 会话失效时清除。普通位置仅把数字经纬度传到本地网页片段，不传名称、地址、登录态或 IM 成员信息。复制链接仍使用原有高德 URI。
2. 本地 Vue 根据 GCJ-02 坐标和当前视口计算可见瓦片，使用与 PC IM 相同的高德路网图来源，在 DOM 上叠加标记。页面不引入第三方脚本，无需 WebGL。内容安全策略限制图片来源，禁止发送 Referer。瓦片索引和级别仍会暴露浏览区域，禁止记录完整链接。
3. 详情页提供刷新，入口错误或 15 秒未完成加载时提示失败。瓦片失败由网页单独提示。单点位于消息坐标，仅开发演示使用 #demo，三条模拟路线依照本地时间每秒更新，头像取自 static/images/bot-avatars。页面隐藏、切回普通地点或卸载时停止计时。演示不读取设备定位，普通位置始终保持静止。复用同一个 WebView 时监听 hashchange 更新点位。

## 验证范围与上线前待办

- 鸿蒙模拟器用独立 uni-app x 工程复用详情页面，Android 模拟器用原生 WebView 验证同一批本地资源。均已验证单点、三点、切回单点、拖动和按钮缩放。未验证完整 IM 包、iOS、真机、双指缩放、实际用户位置和后台行为。
- 当前瓦片路径沿用 PC IM 的实现，仅供技术验证。高德 URI 的免 Key 说明不覆盖此路径。需另行确认瓦片来源、许可、配额、地图审图标识、隐私告知和商业使用范围，参考[高德商务合作说明](https://lbs.amap.com/cooperation/cooperation/)和[服务协议](https://lbs.amap.com/pages/terms)。
- 已在临时验证包内让地图与独立的 LiveKit 音频 WebView 同时运行。三个测试参与者可传输合成语音和测试音。鸿蒙模拟器切换系统麦克风后对端轨道为静音，真人通话仍需真机验证。测试房间、临时凭据、麦克风权限及测试控制条均不进入本分支。
- 三人移动是本地演示。选点、真实用户位置同步和业务语音尚未接入。后续由 App 管理定位、共享生命周期与音频房，增量更新页面中的成员标记，避免逐次重建地图或把轨迹写进 URL。

```sh
pnpm exec vitest run tests/im/imLocationPreview.test.ts tests/im/imLocationCard.test.ts tests/im/imCardDemo.test.ts
pnpm offline-h5:test
pnpm test:i18n-audit
pnpm i18n:audit
```
