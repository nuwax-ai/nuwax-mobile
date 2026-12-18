# App 位置卡片的高德网页详情

Android、iOS、HarmonyOS 共用 `subpackages/pages/im-location/im-location.uvue`。聊天列表继续使用现有静态预览，点击有效位置卡片或已识别成卡片的高德链接后，才在独立页面挂载一个 WebView。H5 和小程序沿用原来的打开方式。

## 数据流与边界

1. `utils/im/imLocationPreview.uts` 对点击的地点取快照，页面路由只携带一次性编号。请求在被消费、跳转失败、超过 10 秒或 IM 会话失效时清除。页面在切换账号后清理内容。
2. `utils/im/imLocationCard.uts` 按[单点标注](https://lbs.amap.com/api/uri-api/guide/mobile-web/point)拼接固定的 HTTPS 入口，使用 GCJ-02 经度、纬度及编码后的名称（空名称回退至地址）。`callnative=0` 请求网页展示。高德会收到上述信息，URL 可能留在浏览记录或网络日志中。不要在日志里输出完整 URL。页面不注入业务登录态，不接收地图网页的业务指令。
3. `location-web-map.uvue` 遇到入口文档错误或 15 秒内未收到加载完成事件时展示失败提示。第三方页面已加载但底图空白、重定向错误页等情形无法仅凭加载事件判断。底部始终保留刷新和地点文字，真实卡片可复制原始标注链接。刷新重建地图组件。
4. 仅开发演示可切换[多点标注](https://lbs.amap.com/api/uri-api/guide/mobile-web/points)，使用三个固定样例。接口上限为 10 个点。勿在 URI 里附带成员信息、实时轨迹或音频房票据。

## 上线前需确认

- [高德 URI FAQ](https://lbs.amap.com/faq/js-api/url-js-api/create-project/46361)说明调用无需 Key。[商务合作说明](https://lbs.amap.com/cooperation/cooperation/)和[服务协议](https://lbs.amap.com/pages/terms)对商业使用另有授权要求。需向高德确认 App 内嵌 URI 与已有卡片瓦片的授权范围及费用，并核查隐私告知。
- 本次只覆盖查看地点。网页标注没有提供这里需要的选点回传、持续更新成员标记和语音房接口。不要用高频重新加载 URL 模拟共享。后续由 App 管理定位权限、共享生命周期和音频房，IM 服务提供成员快照、更新与过期机制。地图需要可控制的动态标记能力，另行验证数据来源和授权。
- 优先在鸿蒙验证真实出图、网页内跳转和返回聊天，再覆盖 Android、iOS。若后续接入语音，需同时验证鸿蒙会议音频与地图 WebView 共存，收起、切换账号或停止共享时核查实际采集状态。

## 验证入口

开发环境「我的 → 消息卡片演示 → 位置」。点击样例，切换「显示三个示例地点」和「返回单点地图」。用真实聊天中的多张卡片检查长按、多选、连续打开不同位置、返回列表、断网刷新、复制链接和切换账号。样例只向高德发送固定公开点位。

```sh
pnpm exec vitest run tests/im/imLocationPreview.test.ts tests/im/imLocationCard.test.ts tests/im/imCardDemo.test.ts
pnpm test:i18n-audit
pnpm i18n:audit
```
