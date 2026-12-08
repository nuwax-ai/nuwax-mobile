'use strict';

const crypto = require('crypto')
const { readMeetingRequest, handleMeetingRequest, TEST_SPACE } = require('./meeting')
const { meetingStore } = require('./meeting-store')
const { MAX_PAYLOAD, callTargetCids, androidCallRouteForCid, iosCallRouteForCid, prepareVoip, prepareNativeVoip, prepareVoipScene, prepareMeetingRingInvitation, prepareMeetingSignal } = require('./voip')

const APP_ID = '__UNI__8BF05E4'          // 本项目的 DCloud AppID
// 后端握手密钥：**只**从环境变量读（uniCloud 控制台 → 云函数 → 环境变量 PUSH_SIGN_KEY）。
// ★代码里绝不留兜底值：本仓库会推送到公开的 GitHub 镜像，硬编码密钥等于公开。
// 未配置环境变量时一律拒绝（fail-closed），部署顺序必须是「先配环境变量，再上传代码」。
const SIGN_KEY = process.env.PUSH_SIGN_KEY || ''
const BATCH_SIZE = 500                    // 单次最多 500 个 cid
// 官方长度上限（uni-push 2.0 服务端 sendMessage 入参说明）：超长会被厂商通道截断或拒绝
const MAX_TITLE = 19                      // 通知栏标题（官方：小于 20，留一格给省略号）
const MAX_CONTENT = 49                    // 通知栏内容（官方：小于 50）
const IOS_INVITATION_RINGTONE = 'nuwax_voip_ring.caf'
// 临时联调开关：设为 1 时输出推送正文、完整 payload 与目标 cid。
// 默认关闭，避免生产云函数日志长期留存用户私聊内容。
const DEBUG_MESSAGE_CONTENT = process.env.PUSH_DEBUG_MESSAGE_CONTENT === '1'
// 部署自检：冷启动打一行环境摘要（只报「有没有」，不打印任何密钥/文案值）。
// ★排障「部署后全部 401」先看这行：signKey=missing ⇒ 该空间/该函数的环境变量没配。
console.log('[push-send] env', JSON.stringify({
  signKey: SIGN_KEY ? 'set' : 'missing',
  debugMessageContent: DEBUG_MESSAGE_CONTENT ? 'on' : 'off',
}))
// 消息分类：★只有鸿蒙通道「必填」，不配会被认定为"营销类别"而限量推送。
// ★华为/小米等 Android 通道的 category 是「自分类权益」，必须先在厂商后台申请到该分类才能传，
//   未申请就传可能被拒或降级 —— 所以我们只默认给 harmony，其余通道留给后端按需显式覆盖。
const DEFAULT_CATEGORY = { harmony: 'IM' }
// 通知分类/渠道只看后端信封 type：
//   type="voip" → VOIP（华为需已申请自分类权益）；仅 scene="call" 使用华为 VoipCall 渠道
//   type="im" → IM；其它/未传保持原逻辑
const IM_CATEGORY = { harmony: 'IM', huawei: 'IM' }
const CALL_CATEGORY = { harmony: 'VOIP', huawei: 'VOIP' }
// ★uni-push sendMessage 没有顶层 channelId 字段，Android 通知渠道只能走 options 厂商透传。
//   官方 options.md 明确给出的是华为 /message/android/notification/channel_id，且要求与
//   端上创建的渠道一致；端上渠道名见 VoipNotificationChannels.kt（来电渠道 v2），
//   这里必须写同一个 id，写错时华为可能直接不展示这条回退通知。
//   小米 /extra.channel_id 是「小米后台申请的通知类别 id」，与端上渠道名不是一回事，
//   单独在下面的 XIAOMI_CHANNEL 里维护（含模板 id）。
const VOIP_CHANNEL = 'nuwax-voip-incoming-v2'
// 业务环境与鸿蒙测试消息标记都由**部署空间**决定（测试空间 → test/带标记，生产空间 → production/不带），
// 这样把本函数整包拷到生产空间时不需要再配任何环境变量。
const isTestSpace = spaceId => spaceId === TEST_SPACE

// ==================== 小米通知类别 + 模板（自分类） ====================
//
// ★为什么必须下发：小米对这三类 channel 在开放平台申请时勾了「使用模板」，服务端强制校验：
//   - 不带 channel_id            → 27001 invalid channel info
//   - 带 channel_id 不带模板 ID  → 10016 template_id is empty
//   不满足时小米直接拒收，个推降级成离线存储（successed_offline），设备端 xmsf 零日志。
//   表现为「划掉 App 后收不到」。
// ★与华为 /message/android/notification/channel_id 不同：小米这个值是
//   **小米后台申请的「通知类别 id」**，不是端上 Android NotificationChannel 名称。
// ★只作用于通知类消息：本文件里走得着的是 sendOrdinaryPush；原生来电走传输/自定义通道，不经过它。
const XIAOMI_CHANNEL = {
  // 单聊 ${sender}$ 发来一条消息 / ${content}$
  IM_P2P: { channelId: '166613', templateId: 'P29264', kind: 'p2p', titleSuffix: ' 发来一条消息' },
  // 群聊 ${sender}$ 在群聊中发来消息 / ${content}$
  IM_GROUP: { channelId: '166614', templateId: 'P29265', kind: 'group', titleSuffix: ' 在群聊中发来消息' },
  // 通话 ${caller}$ 邀请你通话 / 点击接听
  VOIP: { channelId: '167958', templateId: 'P29266', kind: 'voip', titleSuffix: ' 邀请你通话' }
}

// ★小米模板不仅校验 template_params，还会对最终下发的标题/内容做结构校验：
//   标题或内容里必须出现后台申请模板时填的固定文案，否则整条返回
//   10042「文案与模板结构不匹配」并拒收（校验顺序：标题 → 内容）。
//   2026-12-02 用 OpenAPI 实测：
//     title=「测试」                                  → missing fixed segment: 发来一条消息
//     title=「产品群」      + 群聊 channel             → missing fixed segment: 在群聊中发来消息
//     title=「张三 邀请你通话」、content=「语音通话」 → missing fixed segment: 点击接听
//     title=「张三 邀请你通话」、content=「点击接听」 → ok
//   所以模板通道的文案必须由云端补齐固定片段；后端只传昵称/正文。
// ★标题是 uni-push sendMessage 的全局参数，个推没有按厂商覆盖标题的能力，
//   因此这里的改写会同时作用于华为/荣耀/vivo/OPPO/鸿蒙/iOS 通道。
const VOIP_CONTENT_SEGMENT = '点击接听'

/** 按消息类型选小米通知类别；会议卡片同样是「邀请你通话」的模板。 */
function resolveXiaomiChannel(body, payload) {
  const p = payload && typeof payload === 'object' ? payload : {}
  const isVoip = body.type === 'voip' || p.type === 'voip' || p.type === 'meeting_invite' ||
    p.scene === 'call' || p.scene === 'meeting' ||
    p.callId !== undefined || p.calleeId !== undefined
  if (isVoip) return XIAOMI_CHANNEL.VOIP
  if (String(p.convType) === '2') return XIAOMI_CHANNEL.IM_GROUP
  return XIAOMI_CHANNEL.IM_P2P
}

/** 模板变量值：小米要求 1~128 字符、非纯空格、不支持 emoji/特殊符号（\p{So}）。 */
function sanitizeTemplateValue(value, fallback) {
  const s = String(value == null ? '' : value).replace(/\p{So}/gu, '').trim()
  const clipped = Array.from(s).slice(0, 128).join('')
  return clipped.length > 0 ? clipped : fallback
}

/** 小米模板变量：必须与模板预配置的变量名一致（单聊/群聊 sender+content，通话 caller）。 */
function buildXiaomiTemplateParams(channel, sender, content) {
  if (!channel) return null
  const name = sanitizeTemplateValue(sender, '用户')
  if (channel.kind === 'voip') return { caller: name }
  return { sender: name, content: sanitizeTemplateValue(content, '新消息') }
}

/** 小米通知类别 + 模板 → 个推 options.android.XM（与角标/通话渠道用 mergeOptions 合并）。
 * ★键名必须是点号形式：`/extra.channel_id`、`/extra.template_id`、`/extra.template_param`。
 *   写成斜杠路径 `/extra/channel_id` 会被当成不存在的键，值不会进小米的 extra，
 *   结果就是小米返回 27001 invalid channel info（2026-12-02 实测踩坑）。
 *   template_param 是单数，值是模板变量的 JSON 字符串。
 */
function buildXiaomiChannelOptions(channel, sender, content) {
  if (!channel) return null
  const xm = {
    '/extra.channel_id': String(channel.channelId),
    '/extra.template_id': String(channel.templateId)
  }
  const params = buildXiaomiTemplateParams(channel, sender, content)
  if (params != null) xm['/extra.template_param'] = JSON.stringify(params)
  return { android: { XM: xm } }
}

/** 群聊标题原本是群名，模板变量语义是发送者；payload 没带昵称时退回原标题。 */
function templateSenderName(body, payload, fallback) {
  const p = payload && typeof payload === 'object' ? payload : {}
  const raw = body && body.payload && typeof body.payload === 'object' ? body.payload : {}
  const name = p.senderName || raw.senderName || p.displayName || raw.displayName
  return typeof name === 'string' && name.trim() ? name.trim() : fallback
}

/** 标题尾部补模板固定文案；超长时先裁昵称，保证固定片段不被省略号吃掉。 */
function templatedTitle(rawTitle, channel) {
  const base = clip(rawTitle, MAX_TITLE)
  const suffix = channel && channel.titleSuffix
  if (!suffix || base.indexOf(suffix.trim()) >= 0) return base
  return clip(base, Math.max(1, MAX_TITLE - Array.from(suffix).length)) + suffix
}

/** 通话模板要求内容含「点击接听」；IM 模板内容为正文，不加工。 */
function templatedContent(rawContent, channel) {
  const content = clip(rawContent, MAX_CONTENT)
  if (!channel || channel.kind !== 'voip' || content.indexOf(VOIP_CONTENT_SEGMENT) >= 0) return content
  const room = Math.max(1, MAX_CONTENT - Array.from(VOIP_CONTENT_SEGMENT).length - 1)
  return clip(content, room) + '，' + VOIP_CONTENT_SEGMENT
}

/** 分类优先看后端信封 type：voip → VOIP，im → IM；其它类型保持原逻辑。 */
function notificationCategory(body) {
  if (body.type === 'voip') return CALL_CATEGORY
  if (body.type === 'im') return IM_CATEGORY
  return body.category && typeof body.category === 'object' ? body.category : DEFAULT_CATEGORY
}

// vivo 用 IM 分类展示聊天及一对一来电回退通知。原生投递沿用各自的分类。
function ordinaryNotificationCategory(body) {
  const category = notificationCategory(body)
  const peerCall = body.type === 'voip' && body.payload?.scene === 'call'
  // 已部署的 IM 也会省略顶层 type，并携带会话、消息 ID 和 IM 分类。
  const legacyChat = body.type == null && body.payload?.convId && body.payload?.msgId && body.category?.harmony === 'IM'
  if (body.type === 'im' || peerCall || legacyChat) return { vivo: 'IM', ...category }
  return category
}

/**
 * 一对一通话与会议邀请都走来电渠道：两者都是「响铃类」通知，端上渠道已建好
 * （nuwax-voip-incoming-v2 = IMPORTANCE_HIGH + 铃声）。IM 消息不传 channelId。
 * ★会议邀请也要传：华为在 App 被划掉时只展示「通知消息」，没有 channel_id 会落到
 *   默认渠道而没有铃声（2026-12-01 真机复现）。
 */
function notificationChannel(body) {
  if (body.type !== 'voip') return ''
  const scene = body.payload?.scene
  return scene === 'call' || scene === 'meeting' ? VOIP_CHANNEL : ''
}

/**
 * 新契约允许后端只传顶层 type="voip"，payload.type 由云函数回填。
 * ★只在 payload.type 缺失、顶层显式声明 voip，且 payload 带通话/会议标识时补。
 *   加了 scene/callId/calleeId 这一层是为了防止后端把「消息 wire type」放在顶层 type：
 *   一条 msgType=voip 的 IM 消息若被误回填，会走邀请通道并被重写 payload。
 *   IM 普通消息的 payload 只有 convId/convType，不会命中这个条件。
 */
function withEnvelopeType(body) {
  const payload = body.payload
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return body
  if (payload.type !== undefined) return body
  if (body.type !== 'voip') return body
  const looksLikeVoip = payload.scene === 'call' || payload.scene === 'meeting' ||
    payload.callId !== undefined || payload.calleeId !== undefined
  if (!looksLikeVoip) return body
  return Object.assign({}, body, { payload: Object.assign({}, payload, { type: 'voip' }) })
}

/** 只有白名单渠道名才下发，避免调用方注入任意通知渠道。 */
function buildChannelOptions(channelId, category) {
  if (channelId !== VOIP_CHANNEL) return null
  const hw = { '/message/android/notification/channel_id': VOIP_CHANNEL }
  // 华为「音视频通话（VOIP）」自分类权益只作用于通知消息。顶层 category 依赖
  // uni-push 的映射，这里显式写进华为通道参数，避免权益已开通却仍按营销类降级。
  if (category && category.huawei) hw['/message/android/notification/category'] = category.huawei
  return { android: { HW: hw } }
}

/** 厂商角标 options 与通话渠道 options 必须合并，直接赋值会互相覆盖。 */
function mergeOptions(base, extra) {
  if (base == null) return extra
  if (extra == null) return base
  const out = Object.assign({}, base, extra)
  const android = Object.assign({}, base.android || {})
  for (const key of Object.keys(extra.android || {})) {
    android[key] = Object.assign({}, android[key] || {}, extra.android[key])
  }
  if (Object.keys(android).length) out.android = android
  out.ios = Object.assign({}, base.ios || {}, extra.ios || {})
  if (!Object.keys(out.ios).length) delete out.ios
  out.harmony = Object.assign({}, base.harmony || {}, extra.harmony || {})
  if (!Object.keys(out.harmony).length) delete out.harmony
  return out
}

const uniPush = uniCloud.getPushManager({ appId: APP_ID })

// ==================== 厂商离线角标（Vendor Badge Adapter） ====================
//
// 职责边界（架构约定，改动前先读完）：
//   业务层只维护 `unreadCount`（= IM 未读总数），**不出现任何厂商字段名**。
//   由本层的 PushRouter（buildVendorBadgeOptions）+ 各 VendorBadgeAdapter 负责把
//   同一个数字翻译成各厂商 Push Payload 的角标字段。
//
// ★为什么需要这一层：`uni.setAppBadgeNumber()` 只能在 App 进程运行时执行。App 退后台
//   （进程被冻结）或进程被杀时，端上一行代码都不会跑 —— 那一刻桌面角标只能由厂商推送
//   通道在系统侧直接写入。所以「离线角标」必须由服务端塞进厂商 Payload。
//
// ★为什么一次可以带多个厂商：uni-push 的 `options.android` 直接映射到个推
//   `push_channel.android.ups.options`（HBuilderX 内置官方文档 uni-cloud-push/options.md），
//   里面按通道 key（"HW" / "XM" / ...）分组；个推只把当前设备所属通道的那份应用到该通道，
//   其余键忽略。官方 options.md 的示例本身就同时对 XM 和 HW 下发参数
//   ⇒ **服务端不需要知道设备品牌**（后端 UserDevice 也确实只有 platform，没有 brand）。
//
// ★为什么不用顶层 badge 解决 Android：官方 api.md 明确写了
//   `badge` 的平台特性 = 「ios、android-huawei、harmony-huawei
//   （注意：基于uni-app-x的应用在华为手机上暂不支持）」。
//   options 是「厂商文档支持的参数可直接使用」的直通口（api.md options 行），
//   所以华为走 options 下发原生 badge 字段，绕开 uni-app x 的限制 —— **必须真机验证**。
//
// 能力矩阵（2026-11 调研，来源见各 adapter 注释）：
//   华为 HW    ✅ 数字角标：/message/android/notification/badge/{class,set_num}
//   荣耀 HO    ⏳ 语法与华为不同（/android/notification/badge/{badgeClass,setNum}），
//                通道 key 未经本项目真机验证 —— 先 enabled:false，避免整批推送被厂商拒。
//   小米 XM    ❌ 无角标 API：MIUI 角标 = 通知栏条数，系统自动增减，无法指定数字。
//   OPPO OP    ❌ 仅红点（数字角标需厂商准入）。
//   vivo VV    ⚠️ 红点/数字取决于系统开关与 BADGE_ICON 权限，无法稳定指定数字。
//   iOS        ✅ 走顶层 `badge`（APNs aps.badge），不经 options。
//   鸿蒙       ✅ 顶层 `badge` 保留兼容，同时通过 options.harmony.HW 直传
//                Push Kit `/payload/notification/badge`，避免 uni-push 未映射顶层字段。
//
// ⇒ 厂商能做的走这里；做不到的（小米/OPPO/vivo）只能靠 App 运行时
//   setAppBadgeNumber 兜底，或后续接 Foreground Service 方案。

/** 本包桌面入口 Activity 全路径 —— aapt2 dump badging 实证（正式包与调试包一致）。
 *  uni-app x 的 VDOM 包固定为 io.dcloud.uniapp.UniAppActivity；
 *  蒸汽模式（vapor）包换成 io.dcloud.uniappxv.UniAppActivity，两种包灰度期并存。
 *  ★华为 badge.class 必填且必须是 launcher activity，写错整条角标不生效（不报错）。 */
const HW_LAUNCHER_ACTIVITY_VDOM = 'io.dcloud.uniapp.UniAppActivity'
const HW_LAUNCHER_ACTIVITY_VAPOR = 'io.dcloud.uniappxv.UniAppActivity'
/**
 * 请求方声明本条推送目标包的入口 Activity（二选一，都缺省按 VDOM）：
 *   launcherActivity  完整类名（优先级最高，只接受合法 Java 类名）
 *   appRenderMode     'vapor' | 'vdom'
 * 后端按目标设备的安装包类型下发；老版本后端不带这两个字段，行为与之前完全一致。
 */
function resolveHwLauncherActivity(body) {
  const explicit = body && typeof body.launcherActivity === 'string' ? body.launcherActivity.trim() : ''
  if (/^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)+$/.test(explicit) && explicit.length <= 200) return explicit
  const mode = body && typeof body.appRenderMode === 'string' ? body.appRenderMode.trim().toLowerCase() : ''
  return mode === 'vapor' ? HW_LAUNCHER_ACTIVITY_VAPOR : HW_LAUNCHER_ACTIVITY_VDOM
}
/** 华为 set_num 取值 0~99（≥100 系统显示 99+；这里先夹到 99，避免厂商侧拒收）。 */
const VENDOR_BADGE_MAX = 99

/**
 * 【华为】HuaweiBadgeAdapter
 * 华为 Push Kit：AndroidConfig.Notification.Badge
 *   /message/android/notification/badge/class    必填，桌面入口 Activity 全路径
 *   /message/android/notification/badge/set_num  固定值 0~99
 *   /message/android/notification/badge/add_num  累加值 1~99
 * set_num 用真实未读总数 ⇒ 每条推送都把角标拉回服务端口径，丢推送也能自愈；
 * add_num 丢一条就永久偏小且无法自愈，不用。
 * 两者同时存在以 set_num 为准；都为空时华为默认 +1（不是我们要的语义）。
 * @param {number} unreadCount
 * @param {string} launcherActivity 目标包的桌面入口 Activity（见 resolveHwLauncherActivity）
 */
function buildHuaweiBadge(unreadCount, launcherActivity) {
  return {
    '/message/android/notification/badge/class': launcherActivity,
    '/message/android/notification/badge/set_num': unreadCount
  }
}

/**
 * 【鸿蒙】HarmonyHuaweiBadgeAdapter
 * Huawei Push Kit HarmonyOS 通知角标字段：payload.notification.badge.setNum。
 * uni-push 厂商参数以 JSON Pointer 路径透传；使用固定值保证与服务端未读总数一致。
 * @param {number} unreadCount
 */
function buildHarmonyHuaweiBadge(unreadCount) {
  return {
    '/payload/notification/badge': {
      setNum: unreadCount
    }
  }
}

/**
 * 【荣耀】HonorBadgeAdapter（未启用）
 * 荣耀 Magic UI 4.0+ 支持数字角标，字段路径与华为不同：
 *   /android/notification/badge/badgeClass  必填
 *   /android/notification/badge/setNum
 * ⚠️ 通道 key（推定为 "HO"）与字段名均未在本项目真机验证，贸然下发有整批被拒风险。
 */
function buildHonorBadge(unreadCount, launcherActivity) {
  return {
    '/android/notification/badge/badgeClass': launcherActivity,
    '/android/notification/badge/setNum': unreadCount
  }
}
// 小米/OPPO/vivo 没有对应的 adapter：官方就没有「指定数字角标」的字段
// （见文件头能力矩阵），不写空实现，免得后人以为漏了。

/**
 * 适配器注册表：新增厂商只需在这里加一项。
 * channel = 个推 options.android 的通道 key（华为 "HW"，荣耀 "HO"…）。
 * enabled=false 的不参与下发（保留实现，待真机验证后打开）。
 * @type {{vendor:string, channel:string, enabled:boolean, build:(n:number, launcherActivity:string)=>Object}[]}
 */
const VENDOR_BADGE_ADAPTERS = [
  { vendor: 'Huawei', channel: 'HW', enabled: true, build: buildHuaweiBadge },
  { vendor: 'Honor', channel: 'HO', enabled: false, build: buildHonorBadge }
]

/**
 * badge 入参归一：只接受绝对值（Number 或数字字符串）。
 * 官方 `badge` 支持 "+1"/"-1" 这类增量语义，但厂商 set_num 只吃固定值，
 * 增量在离线厂商通道里无法表达 ⇒ 返回 null（调用方保持原样只走顶层 badge）。
 */
function parseBadgeCount(badge) {
  if (badge === undefined || badge === null || badge === '') return null
  const s = String(badge).trim()
  if (!/^\d+$/.test(s)) return null
  const n = parseInt(s, 10)
  return isNaN(n) ? null : n
}

/**
 * PushRouter：业务 unreadCount → Android / HarmonyOS 厂商参数。
 * @param {number|string} badge 服务端算出的未读总数
 * @param {Object} body 请求体（用来决定目标包的入口 Activity，见 resolveHwLauncherActivity）
 * @returns {Object|null} 如 { android: { HW: {...} }, harmony: { HW: {...} } }；null = 本次不下发厂商角标
 */
function buildVendorBadgeOptions(badge, body) {
  const raw = parseBadgeCount(badge)
  if (raw === null) return null
  const unreadCount = Math.max(0, Math.min(raw, VENDOR_BADGE_MAX))
  const launcherActivity = resolveHwLauncherActivity(body)
  const android = {}
  for (const adapter of VENDOR_BADGE_ADAPTERS) {
    if (!adapter.enabled) continue
    android[adapter.channel] = adapter.build(unreadCount, launcherActivity)
  }
  return {
    android,
    harmony: {
      HW: buildHarmonyHuaweiBadge(unreadCount)
    }
  }
}

// 简单签名校验：后端在 header 里带 X-Push-Sign
function verifySign(event) {
  // 环境变量缺失：fail-closed（否则空密钥 + 空 header 会被判为相等）
  if (!SIGN_KEY) {
    console.error('[push-send] PUSH_SIGN_KEY 未配置，拒绝所有请求')
    return false
  }
  const headers = event.headers || {}
  const sign = headers['x-push-sign'] || headers['X-Push-Sign'] || ''
  if (!sign) return false
  const a = Buffer.from(sign)
  const b = Buffer.from(SIGN_KEY)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/** 按码点截断（中文/emoji 不会被切成半个字符），超长补省略号。 */
function clip(value, max) {
  const s = value == null ? '' : String(value).trim()
  const chars = Array.from(s)
  if (chars.length <= max) return s
  return chars.slice(0, max - 1).join('') + '…'
}

/**
 * payload 长度保护：官方上限 800 字符，且要求用 Object 格式（否则离线厂商通道取不到值）。
 * 超长时只保留跳转必需字段（convId/convType）——name/avatar 端上本来就会自己拉，
 * 塞进 payload 既挤占额度，又可能让厂商通道丢弃整段透传数据。
 */
function normalizePayload(payload) {
  const src = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}
  if (JSON.stringify(src).length <= MAX_PAYLOAD) return src
  const slim = {}
  if (src.convId !== undefined && src.convId !== null) slim.convId = src.convId
  if (src.convType !== undefined && src.convType !== null) slim.convType = src.convType
  return slim
}

/**
 * 把未读总数塞进 payload。
 * ★为什么必须这么做：iOS 退后台但进程仍存活时（本项目 UIBackgroundModes 含 audio），
 *   个推长连接不断 ⇒ 服务端判定「在线」，推送以**在线透传**回调到 JS，**不走 APNs**，
 *   顶层 badge 在这一刻不生效（桌面角标不动；Android 走厂商通道所以正常）。
 *   端上只能从 payload 里拿数字自己调 setAppBadgeNumber 补设，见
 *   utils/im/imPushClient.uts → showLocalNoticeForReceive。
 * ★payload 上限 800 字符，超了宁可不加：透传被截断/丢弃比少个角标严重得多。
 */
function attachBadgeToPayload(payload, badge) {
  const n = parseBadgeCount(badge)
  if (n === null) return payload
  const out = Object.assign({}, payload)
  out.badge = n
  if (JSON.stringify(out).length <= MAX_PAYLOAD) return out
  if ((payload.type === 'voip' || payload.type === 'meeting_invite') && payload.senderAvatar) {
    delete out.senderAvatar
    if (JSON.stringify(out).length <= MAX_PAYLOAD) return out
  }
  return payload
}

// ==================== 无 callRoute 时的厂商通道动态判定 ====================
//
// ★为什么在云端查而不是端上：接收端可能无进程（这正是本链路要支持的场景），
//   cid → 厂商 token / 品牌的档案存在个推服务端，是设备上次在线注册时写入并持久化的，
//   云函数按 cid 查档案即可，不依赖接收端 App 存活 —— 与普通厂商通知用同一份数据。
// device_token 非空时按 brand 选路。缺少专用发送能力或查档失败时走普通通知。
async function resolveAutoCallRoute(cid, invocationId, allowHarmony, androidGetuiCids) {
  const getuiRoute = androidGetuiCids?.has(cid)
    ? { cid, platform: 'android', transport: 'android-getui' }
    : null
  if (typeof uniPush.getClientDetailByCid !== 'function') return getuiRoute
  let detail = null
  try {
    const result = await uniPush.getClientDetailByCid(cid)
    const valid = result?.data?.validCids
    detail = valid && typeof valid === 'object' && !Array.isArray(valid) ? valid[cid] : null
  } catch (e) {
    console.error('[push-send] call route lookup failed', JSON.stringify({
      invocationId, error: String((e && e.message) || e).slice(0, 120)
    }))
    return getuiRoute
  }
  const token = typeof detail?.device_token === 'string' ? detail.device_token.trim() : ''
  const brand = typeof detail?.brand === 'string' ? detail.brand.trim().toLowerCase() : ''
  // 全量键名+安全值形态落日志：校准 DCloud 封装与个推原生字段的实际映射。
  const shape = detail && typeof detail === 'object'
    ? Object.fromEntries(Object.entries(detail).map(([k, v]) =>
        [k, typeof v === 'string' ? (/token/i.test(k) ? `len:${v.length}` : v.slice(0, 24)) : v]))
    : null
  const phoneType = detail?.phone_type
  const harmony = allowHarmony && (brand === 'hoshw' || brand === 'hw') &&
    (phoneType === 7 || phoneType === '7')
  const vendorRoute = token && harmony
    ? { cid, platform: 'harmonyos', transport: 'harmony-huawei' }
    : token ? androidCallRouteForCid(cid, brand, phoneType) : null
  const route = vendorRoute ?? getuiRoute
  console.log('[push-send] call route auto', JSON.stringify({
    invocationId, hasVendorToken: token.length > 0, brand,
    detailShape: shape,
    transport: route?.transport ?? null
  }))
  return route
}

/**
 * Event meeting invites carry no conversation/message. When the bound device cannot take a
 * native ring (vendor without call capability, missing profile, expired payload), fall back to
 * an ordinary notification that still opens the meeting on tap.
 */
function meetingNoticeBody(body) {
  const source = body.payload && typeof body.payload === 'object' ? body.payload : {}
  const notice = {
    type: 'meeting_invite',
    inviteId: source.inviteId,
    calleeId: source.calleeId,
    roomName: source.roomName,
    title: source.title,
    mediaType: source.mediaType,
    senderName: source.displayName,
    silent: false,
    groupCall: source.groupCall === true,
    sendTime: source.sendTime,
    expiresAt: source.expiresAt,
  }
  if (source.passcode) notice.passcode = source.passcode
  if (source.senderAvatar) notice.senderAvatar = source.senderAvatar
  // type=im keeps the IM/vivo category; the VOIP category needs vendor self-classification.
  // The notice is only useful while the invitation is alive, so do not outlive the ring window.
  const remaining = Number.isSafeInteger(source.expiresAt) ? source.expiresAt - Date.now() : 60_000
  return { ...body, type: 'im', payload: notice, settings: { ttl: Math.max(1_000, remaining) } }
}

async function sendMeetingRing(body, route, nativeVoip, invocationId, pushEnvironment) {
  if (route != null && nativeVoip != null) return sendNativeVoip(body, route, nativeVoip, invocationId, pushEnvironment === 'test')
  return sendOrdinaryPush(meetingNoticeBody(body), [body.push_clientid], null, null, invocationId)
}

/**
 * 华为 Android 的离线兜底：`ups.transmission` 是数据消息，App 被划掉后华为只离线缓存、
 * 不弹通知也不响铃（真机 2026-12-01 复现，个推侧返回 successed_offline 但设备无感知）。
 * 只有「通知消息」才由系统在进程被杀时展示，并按下发的 channel_id 播放铃声。
 * 所以透传之外再补一条同 cid 的通知：
 *   - App 在线/前台：force_notification=false，不额外打扰，原生来电界面照常；
 *   - App 被杀：系统展示通知并按 nuwax-voip-incoming-v2 渠道响铃，点击进会议/来电页。
 */
const RING_NOTICE_TTL = 60_000
async function sendHuaweiRingNotice(body, cid, nativeVoip, invocationId) {
  const notice = Object.assign({}, body, {
    push_clientid: cid,
    // 透传的 5s ttl 只够在线投递；通知要覆盖整个邀请窗口。
    settings: { ttl: RING_NOTICE_TTL },
  })
  delete notice.callRoute
  return sendOrdinaryPush(
    notice, [cid], { payload: nativeVoip.payload, settings: { ttl: RING_NOTICE_TTL } }, null, invocationId
  )
}

async function sendNativeVoip(body, route, nativeVoip, invocationId, harmonyTestMessage) {
  const huaweiTransmission = route.transport === 'android-huawei'
  const harmony = route.transport === 'harmony-huawei'
  if ((huaweiTransmission || harmony) && typeof uniPush.request !== 'function') {
    return { errCode: 503, errMsg: 'UniPush transmission adapter unavailable', data: { requestId: nativeVoip.requestId } }
  }
  try {
    let result
    if (huaweiTransmission || harmony) {
      const transmission = JSON.stringify({ unipush_version: '2.0', payload: nativeVoip.payload })
      const pushChannel = harmony
        ? { harmony: {
            custom: { HW: {
              type: 'voip_call',
              payload: JSON.stringify({ extraData: JSON.stringify(nativeVoip.payload) })
            } },
            // Huawei requires the test marker while the calling entitlement is in commissioning.
            ...(harmonyTestMessage
              ? { options: { HW: { '/pushOptions/testMessage': true } } }
              : {}),
          } }
        : { android: { ups: { transmission } } }
      // sendMessage builds ups.notification even when force_notification is false.
      result = await uniPush.request({
        method: 'POST',
        module: '/push/single/cid',
        requestData: {
          request_id: nativeVoip.requestId,
          audience: { cid: [route.cid] },
          settings: nativeVoip.settings,
          push_message: { transmission },
          push_channel: pushChannel
        }
      })
      // 华为：透传之后补一条通知消息，保证 App 被杀时系统仍能展示并响铃。
      // 其它 Android 厂商的传输路由（如 android-getui）不受影响。
      // 内层 try：兜底通知失败不能把已经成功的透传结果改写成失败（也不触发 catch 里的补发）。
      if (huaweiTransmission) {
        try { await sendHuaweiRingNotice(body, route.cid, nativeVoip, invocationId) } catch (_) {}
      }
    } else {
      const ios = route.platform === 'ios'
      // 小米通道强制校验通知类别/模板与模板文案结构（27001 / 10016 / 10042），
      // 与普通通知路径保持同一套改写；其它 Android 通道不受影响。
      const xiaomiChannel = route.transport === 'android-xiaomi'
        ? resolveXiaomiChannel(body, nativeVoip.payload) : null
      const titleSource = xiaomiChannel != null && xiaomiChannel.kind === 'group'
        ? templateSenderName(body, nativeVoip.payload, body.title) : body.title
      const nativeOptions = ios
        ? mergeOptions(nativeVoip.options, buildChannelOptions(notificationChannel(body)))
        : mergeOptions(nativeVoip.options, buildXiaomiChannelOptions(xiaomiChannel, titleSource, body.content))
      result = await uniPush.sendMessage({
        push_clientid: [route.cid],
        title: xiaomiChannel != null ? templatedTitle(titleSource, xiaomiChannel) : clip(body.title, MAX_TITLE),
        content: xiaomiChannel != null ? templatedContent(body.content, xiaomiChannel) : clip(body.content, MAX_CONTENT),
        payload: nativeVoip.payload,
        settings: nativeVoip.settings,
        ...(ios ? { category: notificationCategory(body) } : {}),
        force_notification: false,
        request_id: nativeVoip.requestId,
        ...(nativeOptions ? { options: nativeOptions } : {})
      })
    }
    const errCode = result?.errCode ?? -1
    const details = result?.data && typeof result.data === 'object'
      ? Object.entries(result.data).filter(([key, value]) =>
        /^[A-Za-z0-9_-]{10,128}$/.test(key) && key !== route.cid &&
        value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, route.cid))
      : []
    const tasks = details.map(([taskId, targets]) => {
      const status = targets[route.cid]
      return { taskId, status: typeof status === 'string' && /^[A-Za-z0-9_-]{1,50}$/.test(status) ? status : 'unknown' }
    })
    console.log('[push-send] call transport', JSON.stringify({
      invocationId, transport: route.transport, cid: route.cid, callId: nativeVoip.payload.callId,
      requestId: nativeVoip.requestId, scene: nativeVoip.payload.scene, errCode, tasks,
      ...(harmony ? { testMessage: harmonyTestMessage } : {}),
    }))
    return { errCode, data: { requestId: nativeVoip.requestId, tasks } }
  } catch (err) {
    console.error('[push-send] call transport failed', JSON.stringify({ invocationId, cid: route.cid, requestId: nativeVoip.requestId }))
    // 透传失败时通知兜底更关键：否则华为设备彻底静默。单独 try，失败不覆盖上面的错误结果。
    if (huaweiTransmission) {
      try { await sendHuaweiRingNotice(body, route.cid, nativeVoip, invocationId) } catch (_) {}
    }
    return { errCode: -1, data: { requestId: nativeVoip.requestId } }
  }
}

// ==================== 请求体检日志（排查「一次通话收到多条推送」） ====================
//
// ★排查口径：后端每次调用 = 一次独立的推送意图。所以日志必须让「同一条推送被调了几次」
//   一眼可数 —— 每个请求打一行 `[push-send] in` 摘要，收尾再打一行 `[push-send] done` 耗时。
//   ★摘要常开、且不含用户文案：cid 数/去重后数量、信封字段、通话/会议定位字段、路由与耗时
//     已经足够定性「云函数发了多次」还是「后端触发了多次」。
//   ★完整信封不再由环境变量打开：测试空间只配置 PUSH_SIGN_KEY / PUSH_DEBUG_MESSAGE_CONTENT，
//     摘要本身不含正文，逐字段排查看摘要即可。签名头永不打印。
const CID_LOG_LIMIT = 20            // 摘要里最多列出的 cid（足以看出重复/多设备）
const TEXT_HASH_LEN = 8             // 文案指纹长度：比对「是不是同一条」而不落原文

/** 文案指纹：同一 title+content ⇒ 同一指纹。日志不留原文也能判定两次推送是否同一条。 */
function textFingerprint(title, content) {
  return crypto.createHash('sha256')
    .update(`${title == null ? '' : String(title)}\u0000${content == null ? '' : String(content)}`)
    .digest('hex').slice(0, TEXT_HASH_LEN)
}

/**
 * 后端信封摘要。字段顺序固定，日志里一眼能对齐。
 * ★duplicateCids > 0 是硬信号：一次请求里带了重复 cid ⇒ 普通通道会下发多次（见 ids 归一）。
 */
function describeEnvelope(body, event, rawBodyLength) {
  const payload = body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload) ? body.payload : null
  const rawIds = Array.isArray(body.push_clientid) ? body.push_clientid : [body.push_clientid]
  const cids = rawIds.filter(v => typeof v === 'string' && v.length > 0)
  const route = body.callRoute && typeof body.callRoute === 'object' ? body.callRoute : null
  const pick = field => (payload && payload[field] !== undefined ? payload[field] : undefined)
  return {
    httpMethod: event.httpMethod ?? event.method ?? null,
    path: event.path ?? null,
    bodyBytes: rawBodyLength,
    // 信封骨架（区分 IM 普通消息 / 来电呼叫 / 会议邀请与响铃意图）
    type: body.type ?? null,
    scene: body.scene ?? pick('scene') ?? null,
    payloadType: pick('type') ?? null,
    requestId: body.request_id ?? null,
    forceNotification: body.force_notification ?? null,
    category: body.category ?? null,
    badge: body.badge ?? null,
    // 目标设备：这三个数就是判断「一次调用扇出几台设备」的直接依据
    cidCount: rawIds.length,
    distinctCids: new Set(cids).size,
    duplicateCids: rawIds.length - new Set(cids).size,
    cidsSample: cids.slice(0, CID_LOG_LIMIT),
    // 业务定位字段（雪花号一律是字符串，原样打印才不丢精度）
    convId: pick('convId') ?? null,
    convType: pick('convType') ?? null,
    msgId: pick('msgId') ?? null,
    callId: pick('callId') ?? null,
    inviteId: pick('inviteId') ?? null,
    calleeId: pick('calleeId') ?? null,
    mediaType: pick('mediaType') ?? null,
    silent: pick('silent') ?? null,
    groupCall: pick('groupCall') ?? null,
    expiresAt: pick('expiresAt') ?? null,
    sendTime: pick('sendTime') ?? null,
    // 定向路由（后端逐设备投递时才带）
    callRoute: route == null ? null : {
      cid: route.cid ?? null,
      platform: route.platform ?? null,
      transport: route.transport ?? null,
      environment: route.environment ?? null,
      hasRegistrationId: typeof route.registrationId === 'string' && route.registrationId.length > 0,
    },
    // 文案只留长度与指纹
    titleLength: body.title == null ? 0 : Array.from(String(body.title)).length,
    contentLength: body.content == null ? 0 : Array.from(String(body.content)).length,
    textFingerprint: textFingerprint(body.title, body.content),
  }
}

async function handle(event, invocationId, pushEnvironment) {
  if (!verifySign(event)) {
    console.error('[push-send] rejected: invalid sign')
    return { errCode: 401, errMsg: 'invalid sign' }
  }

  const rawBody = event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : (event.body || '{}')
  let body = {}
  try {
    body = JSON.parse(rawBody)
  } catch (e) {
    console.error('[push-send] invalid json body', JSON.stringify({ invocationId, bodyBytes: rawBody.length }))
    return { errCode: 400, errMsg: 'invalid json body' }
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) return { errCode: 400, errMsg: 'invalid request body' }
  // 顶层 type="voip" 是通话/会议的显式声明；payload.type 缺失时由云函数回填。
  body = withEnvelopeType(body)
  const iosRegistrations = body.payload?.iosVoip
  // APNs 业务环境：生产空间固定 production；测试空间默认 development，可用环境变量覆盖。
  const apnsEnvironment = pushEnvironment === 'test'
    ? (process.env.NUWAX_VOIP_IOS_APNS_ENVIRONMENT || 'development')
    : 'production'
  const androidGetuiIds = Array.isArray(body.payload?.androidGetui)
    ? callTargetCids(body.payload.androidGetui)
    : null
  const androidGetui = new Set(androidGetuiIds ?? [])
  if (body.payload && (Object.prototype.hasOwnProperty.call(body.payload, 'iosVoip') ||
      Object.prototype.hasOwnProperty.call(body.payload, 'androidGetui'))) {
    const { iosVoip, androidGetui: _androidGetui, ...deliveryPayload } = body.payload
    body = { ...body, payload: deliveryPayload }
  }
  // ★每个请求一行摘要：数 `[push-send] in` 的行数 = 后端/网关实际调了几次。
  try {
    console.log('[push-send] in', JSON.stringify({ invocationId, ...describeEnvelope(body, event, rawBody.length) }))
  } catch (e) {
    // 日志异常绝不能影响投递
    console.error('[push-send] in log failed', invocationId)
  }
  const scene = prepareVoipScene(body)
  if (scene?.error) return { errCode: 400, errMsg: scene.error }
  if (scene?.meeting && JSON.stringify(scene.meeting).length > MAX_PAYLOAD) {
    return { errCode: 400, errMsg: 'meeting invitation payload too large' }
  }
  // 响铃会议与单聊来电共用逐设备选路。无显式路由时查询 IM 的 iOS 登记或个推厂商档案。
  const meetingRequested = scene?.meeting != null &&
    body.payload?.silent !== true
  // 响铃字段不完整/已过期时回退普通 IM 通知，不能整条 400——否则用户连会议卡片都收不到。
  // 事件版会议（无 msgId）没有消息可查，响铃载荷全部来自推送本体：校验口径走
  // prepareMeetingSignal，与端上 VoipPushPayload 的 signal 分支一致。
  const eventMeeting = scene?.event === true
  const ringAttempt = meetingRequested
    ? (eventMeeting ? prepareMeetingSignal(body, Date.now()) : prepareMeetingRingInvitation(body))
    : null
  const meetingRinging = ringAttempt != null && ringAttempt.error == null && ringAttempt.expired !== true
  const strictCids = scene?.call != null || meetingRinging
  // 会议响铃排查：只记决策相关的布尔与会议定位字段，不落邀请正文或用户身份。
  if (scene?.meeting != null) {
    console.log('[push-send] meeting decision', JSON.stringify({
      hasCallRoute: body.callRoute != null,
      // event=true ⇒ 后端离线推送的事件版会议（无 msgId，响铃字段全在 payload 里）
      event: eventMeeting,
      silent: body.payload?.silent === true,
      inviteId: body.payload?.inviteId ?? null,
      roomName: body.payload?.roomName ?? null,
      mediaType: body.payload?.mediaType ?? null,
      convType: body.payload?.convType ?? null,
      hasCallId: typeof body.payload?.callId === 'string',
      hasCalleeId: typeof body.payload?.calleeId === 'string',
      hasExpiresAt: Number.isSafeInteger(body.payload?.expiresAt),
      hasSendTime: Number.isSafeInteger(body.payload?.sendTime),
      ringRequested: meetingRequested,
      ringError: ringAttempt?.error ?? null,
      ringExpired: ringAttempt?.expired === true,
      meetingRinging
    }))
  }
  const harmonyRoute = body.callRoute?.transport === 'harmony-huawei'
  const harmonyMeetingEnabled = process.env.NUWAX_VOIP_HARMONY_MEETING_RING !== '0'
  const skipMeetingNativeRoute = scene?.meeting && (!meetingRinging || (harmonyRoute && !harmonyMeetingEnabled))
  const nativeAttempt = skipMeetingNativeRoute ? null : prepareNativeVoip(body, Date.now(), pushEnvironment)
  const nativeVoip = nativeAttempt?.error && strictCids && !harmonyRoute ? null : nativeAttempt
  if (nativeVoip) {
    if (nativeVoip.error) return { errCode: 400, errMsg: nativeVoip.error }
    if (nativeVoip.expired) return { errCode: 0, data: { skipped: true } }
    if (!body.title || !body.content) return { errCode: 400, errMsg: 'title/content required' }
    if (!nativeVoip.notificationOnly) return sendNativeVoip(body, body.callRoute, nativeVoip, invocationId, pushEnvironment === 'test')
  }

  const ids = strictCids
    ? callTargetCids(body.push_clientid)
    : Array.isArray(body.push_clientid) ? body.push_clientid : [body.push_clientid]
  if (!ids?.length || !ids[0]) return { errCode: 400, errMsg: 'push_clientid required' }
  if (!body.title || !body.content) return { errCode: 400, errMsg: 'title/content required' }

  // 会议场景不再走 prepareVoip：事件版没有 msgId，消息版已有 scene.meeting 兜底载荷，
  // 再按「voip 必须带 convId+msgId」校验只会把整条邀请 400 掉。
  const voip = scene ? (scene.call ?? null) : prepareVoip(body)
  if (voip && voip.error) return { errCode: 400, errMsg: voip.error }
  if (voip && voip.expired) return { errCode: 0, errMsg: 'expired invitation skipped', data: { skipped: true, batches: 0 } }

  // iOS 读 IM 登记，其他设备继续按个推档案选路。普通通知合并发送。
  const invitation = scene?.call ?? (meetingRinging ? ringAttempt : null)
  if (body.callRoute == null && invitation != null) {
    const allowHarmony = scene?.call != null || harmonyMeetingEnabled
    const results = []
    const notificationCids = []
    for (let i = 0; i < ids.length; i++) {
      const cid = ids[i]
      const iosRoute = iosCallRouteForCid(cid, iosRegistrations, apnsEnvironment)
      const route = iosRoute ?? await resolveAutoCallRoute(
        cid, invocationId, allowHarmony, androidGetui)
      if (route != null) {
        const native = prepareNativeVoip({
          ...body, push_clientid: cid, payload: invitation.payload, callRoute: route,
        }, Date.now(), pushEnvironment)
        if (native?.expired) {
          results.push({ cid, transport: route.transport, skipped: true, errCode: 0 })
          continue
        }
        if (native?.error) {
          console.error('[push-send] call route rejected', JSON.stringify({
            invocationId, transport: route.transport, callId: invitation.payload.callId, reason: native.error,
          }))
          results.push({ cid, transport: route.transport, errCode: 400, errMsg: native.error })
          continue
        }
        if (native != null && !native.notificationOnly) {
          const sent = await sendNativeVoip(body, route, native, invocationId, pushEnvironment === 'test')
          results.push({ cid, delivery: 'native', transport: route.transport,
            errCode: sent.errCode, ...sent.data })
          continue
        }
      }
      notificationCids.push(cid)
    }
    if (notificationCids.length > 0) {
      const sent = await sendOrdinaryPush(
        { ...body, push_clientid: notificationCids },
        notificationCids,
        scene?.call != null ? voip : null,
        scene?.meeting,
        invocationId,
      )
      results.push({ delivery: 'notification', errCode: sent.errCode, cids: notificationCids })
    }
    const failed = results.find(entry => entry.errCode !== 0)
    return {
      errCode: failed?.errCode ?? 0,
      errMsg: failed ? 'call delivery failed for some devices' : 'ok',
      data: { total: ids.length, results },
    }
  }

  return sendOrdinaryPush(body, ids, voip, scene?.meeting, invocationId)
}

/**
 * 入口：给每次调用挂一个 invocationId 并记录耗时。
 * ★耗时是排查「后端重试」的关键：后端调云函数的超时默认 3s，超过就会被判可重试失败
 *   并进补推队列（30s 起指数退避，最多 12 次）⇒ 端上就会收到同一条推送多次。
 *   所以 `[push-send] done ... ms=` 若接近或超过 3000，先怀疑超时重试，而不是云函数重发。
 */
exports.main = async (event, context) => {
  if (event?.Type === 'Timer' && event.TriggerName === 'pruneMeetingInvites') {
    try {
      await meetingStore(uniCloud).prune()
    } catch (e) {
      // 清理失败只记日志：过期记录不能影响普通推送入口。
      console.error('[push-send] prune failed', (e && e.message) || String(e))
    }
    return
  }
  const spaceId = context?.SPACEINFO?.spaceId
  const pushEnvironment = isTestSpace(spaceId) ? 'test' : 'production'
  const invocationId = crypto.randomBytes(4).toString('hex')
  const startedAt = Date.now()
  let code = 'threw'
  try {
    const meeting = readMeetingRequest(event)
    const result = meeting
      ? await handleMeetingRequest(uniCloud, uniPush, process.env, event, meeting, spaceId,
        (body, route, native) => sendMeetingRing(body, route, native, invocationId, pushEnvironment))
      : await handle(event, invocationId, pushEnvironment)
    code = result && typeof result === 'object' ? (result.errCode ?? null) : 'invalid'
    return result
  } finally {
    console.log('[push-send] done', JSON.stringify({
      invocationId,
      errCode: code,
      ms: Date.now() - startedAt,
    }))
  }
}

async function sendOrdinaryPush(body, ids, voip, meeting, invocationId) {
  // 先裁剪再塞角标：normalizePayload 超长时只保留 convId/convType，会把 badge 一起丢掉
  const payload = attachBadgeToPayload(voip?.payload ?? meeting ?? normalizePayload(body.payload), body.badge)
  // ★小米模板通道：标题/内容必须带后台模板的固定文案，否则 10042 拒收（见 VOIP_CONTENT_SEGMENT）。
  const xiaomiChannel = resolveXiaomiChannel(body, payload)
  const titleSource = xiaomiChannel && xiaomiChannel.kind === 'group'
    ? templateSenderName(body, payload, body.title)
    : body.title
  // 长度限制：厂商通道会静默截断甚至拒绝，先按官方上限裁好（按码点裁，不切坏 emoji）
  // 裁剪放在模板改写内部完成，避免先裁再拼把固定片段挤掉。
  const title = templatedTitle(titleSource, xiaomiChannel)
  const content = templatedContent(body.content, xiaomiChannel)
  const category = ordinaryNotificationCategory(body)
  const privateInvitation = voip || payload.type === 'meeting_invite'
  const iosInvitationOptions = privateInvitation && String(payload.silent) !== 'true'
    ? { ios: { aps: { alert: { title, body: content }, sound: IOS_INVITATION_RINGTONE } } }
    : null
  // 响铃邀请的回退通知不应沿用 SDK 默认的 1 小时离线保留期。
  const expiry = body.settings && Number.isSafeInteger(body.settings.ttl) ? body.settings.ttl : null
  // 厂商离线角标参数（App 进程不在时唯一能改桌面角标的途径）
  const vendorBadgeOptions = buildVendorBadgeOptions(body.badge, body)
  // 通话与会议响铃都下发电渠渠道参数；IM 消息不传 channelId。
  const channelOptions = buildChannelOptions(notificationChannel(body), category)
  // ★小米通知类别 + 模板：缺 channel_id/template_id 会被小米 27001/10016 拒收；
  //   template_param 用改写前的原始昵称/正文，变量名与模板一致。
  const sendOptions = mergeOptions(
    mergeOptions(mergeOptions(vendorBadgeOptions, channelOptions), iosInvitationOptions),
    buildXiaomiChannelOptions(xiaomiChannel, titleSource, body.content)
  )

  // 运维日志：证明「后端确实调了云函数」，并回显本次下发的关键参数
  // （uniCloud 控制台 → 云函数 push-send → 日志）。
  // ★不落文案与 payload 明文：云端日志多人可查，消息内容属于用户隐私。
  //   要核对"文案被截断/角标没生效"，看响应里的 applied 回显即可。
  console.log('[push-send] req', JSON.stringify({
    invocationId,
    cidCount: ids.length,
    cidSample: privateInvitation ? undefined : ids.slice(0, 2),
    titleLength: title.length,
    contentLength: content.length,
    convId: privateInvitation ? undefined : (payload && payload.convId ? payload.convId : null),
    convType: payload && payload.convType ? payload.convType : null,
    payloadLength: JSON.stringify(payload || {}).length,
    badge: body.badge === undefined ? null : body.badge,
    inputCategory: body.category ?? null,
    category,
    // 小米通知类别：166613 单聊 / 166614 群聊 / 167958 通话；模板见 XIAOMI_CHANNEL
    xiaomiChannel: xiaomiChannel ? xiaomiChannel.channelId : null,
    // 保留 feat-2026.11 的在线通知策略，展示由客户端前后台状态决定。
    force_notification: false,
    // ★幂等键照打：回退路径的 request_id 是云函数按 (cid, callId) 派生的哈希，
    //   排查「后端重试是否被厂商去重」时必须能对上这个值。
    requestId: body.request_id || null,
    ...(voip ? { kind: 'voip', ttl: voip.settings.ttl } : {})
  }))
  if (DEBUG_MESSAGE_CONTENT && !privateInvitation) {
    console.log('[push-send] message detail', JSON.stringify({
      push_clientid: ids,
      title,
      content,
      payload,
      badge: body.badge === undefined ? null : body.badge,
      category,
      force_notification: false,
      request_id: body.request_id || null
    }))
  }

  const results = []
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const chunk = ids.slice(i, i + BATCH_SIZE)
    const args = {
      push_clientid: chunk,
      title: title,
      content: content,
      payload: payload,
      force_notification: false,
      category: category,
      request_id: body.request_id || undefined
    }
    // Ringing invites must not use the SDK's one-hour default retention.
    // Forward only the validated TTL; vendor capabilities/options need separate approval.
    if (voip) args.settings = voip.settings
    else if (expiry !== null) args.settings = { ttl: Math.min(Math.max(expiry, 1_000), 3_600_000) }
    // ★角标：Number 或 String（"+1"/"-1"/绝对值）。同一批 cid 只能共用一个值，
    //   因此调用方必须保证一批 = 同一个接收者的设备（见 docs/engineering/im-offline-push.md）。
    //   顶层 badge 只吃 iOS（APNs aps.badge）与鸿蒙通道；华为等 Android 厂商通道
    //   不认它（官方标注「基于 uni-app-x 的应用在华为手机上暂不支持」）⇒ 见下面的 options。
    if (body.badge !== undefined && body.badge !== null && body.badge !== '') {
      args.badge = body.badge
    }
    // ★Android 厂商离线角标：华为走 Push Kit 原生字段，系统侧直接写桌面图标，
    //   全程不依赖 App 进程（验收场景 C：进程被杀仍要显示数字）。
    //   通话的 VoipCall 渠道已合并进同一份 options，避免覆盖角标字段。
    if (sendOptions != null) {
      args.options = sendOptions
    }
    try {
      const res = await uniPush.sendMessage(args)
      console.log('[push-send] batch', JSON.stringify({ invocationId, cids: chunk.length, errCode: res && res.errCode, errMsg: res && res.errMsg }))
      // errCode=0 只代表 DCloud 受理，不代表送达；完整结果里可能有按端的任务 id / 失败明细
      if (!privateInvitation) console.log('[push-send] batch res', JSON.stringify({ invocationId, res }))
      results.push(res)
    } catch (err) {
      console.error('[push-send] batch threw:', JSON.stringify({ invocationId, message: (err && err.message) || String(err) }))
      results.push({ errCode: -1, errMsg: (err && err.message) || String(err), push_clientid: chunk })
    }
  }

  const failed = results.filter(r => r && r.errCode)
  return {
    errCode: failed.length ? failed[0].errCode : 0,
    errMsg: failed.length ? failed[0].errMsg : 'ok',
    data: {
      total: ids.length,
      batches: results.length,
      failedBatches: failed.length,
      // 回显裁剪后的实际下发值，便于排查"文案被截断/角标没生效"
      applied: {
        titleLength: Array.from(title).length,
        contentLength: Array.from(content).length,
        payloadLength: JSON.stringify(payload).length,
        badge: body.badge === undefined ? null : body.badge,
        // 厂商角标实际下发值（华为 set_num 等）：排查「后台收推送但桌面没数字」时先看这里
        vendorBadge: vendorBadgeOptions,
        // 小米通知类别 + 模板实际下发值：排查「小米收不到」时先看这里
        xiaomiChannel: xiaomiChannel ? { channelId: xiaomiChannel.channelId, templateId: xiaomiChannel.templateId } : null,
        category: category
      },
      results
    }
  }
}
