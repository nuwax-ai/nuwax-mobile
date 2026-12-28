# App 位置详情的本地 Vue 地图

Android、iOS、HarmonyOS 在聊天列表沿用静态预览。点击位置卡片后，`subpackages/pages/im-location/im-location.uvue` 在独立页面挂载一个 WebView，加载随 App 打包的 `static/im-location.html`。H5 和小程序沿用原来的打开方式。

## 运行与打包

- 使用常规 `pnpm offline-h5:prepare` 或项目 HBuilderX CLI 封装时，预处理会从 HBuilderX 的 uniapp-cli-vite 插件复制 Vue 运行时及许可证。常规 IDE App 编译通过 Vite 配置自动准备同一资源。脱离工程配置直接调用编译器时，先执行 `node scripts/prepare-im-location.mjs`。自定义安装目录用 `HX_APP_ROOT` 指向包含 plugins 的目录。
- 开发调试时可通过路由 `/subpackages/pages/im-cards-demo/im-cards-demo` 打开消息卡片演示页，查看「位置 → 发送位置 · 模拟三人共享」。「我的」页面不提供入口。点击底部「发送位置」可用原型的五个示例地点演练选点、过滤、发卡和点卡查看。示例坐标仅供界面验证。点击共享卡可观察三枚移动头像、收起、退出和结束。演示只在页面内添加卡片，不请求系统定位、麦克风或 IM 发信。
- 地图 HTML、脚本和 Vue 随包分发，底图仍需联网。入口位于 `static/`，使 iOS WebView 可读取 `app/im-location/`，并复用同目录的 `uni.webview.1.5.5.js`，不依赖可选的 offline-h5 包。排查包内容时核对 im-location.html、map.js、vue.runtime.global.prod.js、vue.LICENSE 和 static 根目录的桥接脚本。
- Vue 3.4.21 及其 MIT 许可证固定在 `static/app/im-location/`，不得在编译期间才生成或从 offline-h5 复用；HBuilderX 自定义基座需要重新同步 App 资源。CLI 编译与 Android 本地打包会校验地图资源；HBuilderX 图形界面或云端下载的 APK、AAB、IPA、HAP 交付前执行 `python3 scripts/verify-im-location-resources.py <成品路径>`，不可只看源码目录。

## 与 PC IM 的接口对齐

- 以 nuwax-im `main` 的 `98c00e2821669d10ea932ff6e6684e42df059fe2` 为基准。发送使用 `location` 类型，坐标为 GCJ-02，精度收口到六位，`provider` 为 `amap`，空名称和地址不写入消息体。解析器拒绝无效坐标。
- 搜索与逆地理编码使用相同的 IM 端点。PC 的高德链接可作为移动端位置卡打开，未提供名称或地址时分享链接使用 PC 的「位置」兜底。不同于 PC 跳新窗口，移动端在 App 内显示详情。
- 该版本 PC IM 仅实现单点位置，没有多人实时共享协议。移动端共享演示不作为真实业务入口。

## 数据流

1. `utils/im/imLocationPreview.uts` 保存一次性快照，页面路由只传编号。消费、跳转失败、超时 10 秒或 IM 会话失效时清除。普通位置仅把数字经纬度传到本地网页片段，不传名称、地址、登录态或 IM 成员信息。复制链接仍使用原有高德 URI。
2. 本地 Vue 根据 GCJ-02 坐标和当前视口计算可见瓦片，使用与 PC IM 相同的高德路网图来源，在 DOM 上叠加标记。页面不引入第三方脚本，无需 WebGL。内容安全策略限制图片来源，禁止发送 Referer。瓦片索引和级别仍会暴露浏览区域，禁止记录完整链接。
3. 入口错误或 15 秒未完成加载时点击提示重试。瓦片失败由网页单独提示。单点位于消息坐标，仅开发演示使用 #demo，三条模拟路线依照本地时间每秒更新，头像取自 static/images/bot-avatars。页面隐藏、切回普通地点或卸载时停止计时。演示不读取设备定位，普通位置始终保持静止。复用同一个 WebView 时监听 hashchange 更新点位。

## 发送与查看位置

- 参考 [App v5 原型](https://agent.nuwax.com/static/file-preview.html?sk=86ce102597a941939f517fbb9ea02a7b) 和 [需求第 13 节](https://agent.nuwax.com/repo/doc/iKtTnvhVhWYAxJuT?toc=1)。App 普通单聊、群聊从「+ → 位置」直接进入选点。实时共享入口暂不开放。系统定位模块和前台权限需要重新构建基座。参考 [uni.getLocation](https://doc.dcloud.net.cn/uni-app-x/api/get-location) 和 [鸿蒙定位配置](https://doc.dcloud.net.cn/uni-app-x/collocation/manifest-harmony.html)。
- 选点页就绪后请求一次系统 WGS-84 坐标。Android 先申请前台粗略和精确位置，已有精确权限时直接定位；鸿蒙请求系统高精度定位，并由系统申请准确位置权限。拒绝或定位无回调时保留手动选点和搜索，可点定位按钮重试：鸿蒙等待 30 秒，其余平台等待 10 秒。系统坐标按 PC IM 的算法转换到 GCJ-02。地图点击和拖动结束由本地 Vue 通过 uni.webview 仅上报坐标，不能指示宿主发送消息。初始地图中心不能直接发送。
- 搜索和逆解析经 servers/imLocation.uts 调用 IM 的 location/search 与 location/regeo。服务端代理仍依赖高德配置，空关键词没有附近接口。默认并行查询「地铁站」「小区」「大厦」「商场」，仅保留 3 公里内的地点，按距离排序，落点置顶，最多另列 20 项。相同坐标或相距不足 100 米的同名地点只保留一项。部分查询失败仍展示其余结果。每个选点页在上次查询中心 150 米范围内复用本页候选，重新按当前落点计算距离。一次未命中缓存的地图选点会产生 1 次逆解析和 4 次搜索，分类结果不覆盖全部周边业态。用户输入关键词后按原词搜索，携带地图中心作为排序参考。选中搜索结果后再次逆解析以补全省市区，保留搜索结果的名称和坐标；逆解析结束前暂不可发送，失败时保留搜索返回的地址。地址支持换行展示。逆解析无结果时保留手选坐标。输入、拖图、点击候选都使旧查询失效。
- 通过一次性编号绑定原会话，POST /api/instant-message/messages 使用 location 消息体。失败留在选点页，重试同一消息使用同一 clientMsgId。收到 msgId 和 seq 后交给 ChatOutbox 确认并更新会话列表。会话身份切换时销毁待处理数据。禁止将坐标、地点和搜索词写入诊断日志。
- 真实详情页只在主动点距离时请求所在地，显示直线距离。演示页有示例耗时，实际路线时间待服务端支持。导航选图通过地图应用的路线 URI 传递目的地，地图应用唤起依赖系统及应用支持，腾讯地图来源参数需要结合实际开发者 Key 和设备验证。更多支持复制当前地点的高德链接，结构化消息可通过原消息编号进入单条转发。打车复制目的地名称及地址，不跳转云助理。

## 验证范围与上线前待办

- 鸿蒙与 Android 模拟器使用独立 uni-app x 验证包，复用选点、地图、卡片和详情页。两端均演练了拖图、输入 MOD、选中第二项、发送、查看、更多和导航选图。网络和登录依赖由验证包替代。另用测试站登录的同账号隔离群验证 Android 发送、PC Web 和鸿蒙同步收卡及鸿蒙点卡查看详情。临时测试包直接打开目标会话。生产配置、跨账号互收、真机权限和定位、iOS、双指缩放及后台行为仍待验证。
- 当前瓦片路径沿用 PC IM 的实现，仅供技术验证。高德 URI 的免 Key 说明不覆盖此路径。需另行确认瓦片来源、许可、配额、地图审图标识、隐私告知和商业使用范围，参考[高德商务合作说明](https://lbs.amap.com/cooperation/cooperation/)和[服务协议](https://lbs.amap.com/pages/terms)。
- 已在临时验证包内让地图与独立的 LiveKit 音频 WebView 同时运行。三个测试参与者可传输合成语音和测试音。鸿蒙模拟器切换系统麦克风后对端轨道为静音，真人通话仍需真机验证。测试房间、临时凭据、麦克风权限及测试控制条均不进入本分支。
- 三人移动是本地演示。选点、真实用户位置同步和业务语音尚未接入。后续由 App 管理定位、共享生命周期与音频房，增量更新页面中的成员标记，避免逐次重建地图或把轨迹写进 URL。

```sh
pnpm exec vitest run tests/im/imLocationPreview.test.ts tests/im/imLocationCard.test.ts tests/im/imCardDemo.test.ts
pnpm offline-h5:test
pnpm test:i18n-audit
pnpm i18n:audit
```
