'use strict'

const { createHash, randomBytes } = require('crypto')
const { androidCallRouteForCid, iosCallRouteForCid, prepareNativeVoip, withSenderAvatar } = require('./voip')
const { startOptions, endOptions } = require('./live-activity')
const activityAPNS = require('./apns-live-activity')

const { meetingStore } = require('./meeting-store')
// push-send-test 与 push-send 可同空间部署。测试 App 的 Bearer 只交给测试 IM。
const TEST_IM_ORIGIN = 'https://testagent.xspaceagi.com'
const PUSH_ENVIRONMENT = 'test'
exports.PUSH_ENVIRONMENT = PUSH_ENVIRONMENT
// 测试函数默认用 development，TestFlight 生产签名包可通过函数环境变量覆盖。
const apnsEnvironmentFor = config => config.NUWAX_VOIP_IOS_APNS_ENVIRONMENT || 'development'
exports.apnsEnvironmentFor = apnsEnvironmentFor
const INVITE_TTL = 60_000
const BINDING_TTL = 30 * 24 * 60 * 60_000
const id = value => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n
const inviteId = value => typeof value === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(value)
const cloudId = value => typeof value === 'string' && /^mc-[0-9a-f]{32}$/.test(value)
const cidPattern = /^[A-Za-z0-9_-]{1,128}$/
const registrationPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
// Devices register their own CID and are trusted after the push challenge below. iOS also
// pins the PushKit registration/environment because APNs routing depends on it.
const ROUTE_PLATFORMS = new Set(['ios', 'android', 'harmonyos'])
const hash = value => createHash('sha256').update(value).digest('hex')
const ok = data => ({ code: '0000', data })
const error = (errCode, errMsg) => ({ errCode, errMsg })

// Parse IM's int64 numeric literals before JSON.parse can round them. Leave quoted text,
// fractions and exponents intact. The platform may also serialize longs as strings.
function parseIm(text) {
  return JSON.parse(text.replace(/"(?:[^"\\]|\\[\s\S])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    token => /^-?\d{16,}$/.test(token) ? JSON.stringify(token) : token))
}

async function callIm(origin, cloud, authorization, path, body) {
  const response = await cloud.httpclient.request(origin + '/api/instant-message' + path, {
    method: body == null ? 'GET' : 'POST',
    headers: { Authorization: authorization, 'Content-Type': 'application/json' },
    content: body,
    dataType: 'text',
    followRedirect: false,
    timeout: 3000,
  })
  if (response.status === 401 || response.status === 403) return error(response.status, 'IM authentication failed')
  if (response.status !== 200 || typeof response.data !== 'string') return error(502, 'IM request failed')
  return parseIm(response.data)
}

function readMeetingRequest(event) {
  if (event?.httpMethod !== 'POST' && event?.method !== 'POST') return null
  if (typeof event.body !== 'string' || event.body.length > 16_384) return null
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body
    const body = JSON.parse(raw)
    return typeof body?.meetingAction === 'string' ? body : null
  } catch (_) { return null }
}
exports.readMeetingRequest = readMeetingRequest

/** Older iOS clients omit `platform`; anything unrecognized stays out. */
function readRoute(body, environment) {
  if (typeof body.cid !== 'string' || !cidPattern.test(body.cid)) return null
  const platform = body.platform === undefined ? 'ios' : body.platform
  if (!ROUTE_PLATFORMS.has(platform)) return null
  if (platform === 'ios') {
    if (typeof body.registrationId !== 'string' || !registrationPattern.test(body.registrationId) ||
        body.environment !== environment ||
        (body.activityVersion !== undefined && ![1, 2].includes(body.activityVersion)) ||
        (body.activityDisabled !== undefined && (body.activityVersion !== 2 || body.activityDisabled !== true || body.activityStartToken != null)) ||
        (body.activityVersion === 2 && environment !== 'development')) return null
    return { cid: body.cid, platform, registrationId: body.registrationId,
      ...(body.activityVersion === 1 ? { activityVersion: 1 } : {}),
      ...(body.activityVersion === 2 ? { activityVersion: 2, environment } : {}),
      ...(body.activityDisabled === true ? { activityDisabled: true } : {}) }
  }
  // ★Android 的「原生来电能力位」由端上显式声明（只有基座里带
  //   VoipPushPayload signal 分支 + VoipBridge.receiveSignalMeetingInvitation 才成立）。
  //   老包 / 老基座收到 signal 透传会被原生桥判成「不是 VoIP 载荷」而整条丢弃，
  //   连普通通知都不会出现 —— 所以没声明能力的一律继续走普通通知回退，不做默认。
  if (platform === 'android' && body.nativeRing === true) return { cid: body.cid, platform, nativeRing: true }
  return { cid: body.cid, platform }
}

function activityScope(tenant, actor, route) {
  return JSON.stringify([tenant, actor, route.cid, route.registrationId, route.environment])
}

function activityUpdateScope(tenant, actor, route, invite) {
  return JSON.stringify([tenant, actor, route.cid, route.registrationId, route.environment, invite, 'update'])
}

async function bindActivityUpdate(store, tenant, actor, body, environment, config) {
  const route = readRoute({ ...body, platform: 'ios', activityVersion: 2 }, environment)
  if (!route || !cloudId(body.inviteId)) return error(400, 'Invalid activity registration')
  const encrypted = activityAPNS.encryptToken(body.activityToken, config.NUWAX_ACTIVITY_TOKEN_KEY,
    activityUpdateScope(tenant, actor, route, body.inviteId))
  if (!encrypted) return error(400, 'Invalid activity registration')
  const result = await store.atomic(async tx => {
    const bound = await tx.get(tenant + ':device:' + route.cid)
    const record = await tx.get(tenant + ':invite:' + body.inviteId)
    const handled = await tx.get(tenant + ':handled:' + body.inviteId + ':' + actor)
    if (bound?.actor !== actor || bound.activityVersion !== 2 || bound.activityDisabled === true || bound.registrationId !== route.registrationId ||
        bound.environment !== environment || !record?.invitation || !record.result.invitedUserIds.includes(actor) || handled) return false
    await tx.set(tenant + ':activity:' + body.inviteId + ':' + route.cid,
      { kind: 'activity', tenant, actor, cid: route.cid, registrationId: route.registrationId,
        environment, activityToken: encrypted }, record.expiresAt + 60_000)
    return true
  })
  console.log('[push-send] activity update registration', JSON.stringify({ registered: result }))
  return result ? ok({ registered: true }) : error(404, 'Invitation unavailable')
}

async function bindDevice(store, push, tenant, actor, body, environment, pushEnvironment, config) {
  const route = readRoute(body, environment)
  if (!route) return error(400, 'Invalid push route')
  const { cid, platform } = route
  const routeKey = tenant + ':device:' + cid
  const challengeKey = tenant + ':claim:' + actor + ':' + cid + ':' + (route.registrationId ?? platform)
  const rateKey = tenant + ':claim-rate:' + actor
  const record = { kind: 'route', tenant, actor, ...route }
  const nonce = randomBytes(24).toString('hex')

  const result = await store.atomic(async tx => {
    const active = await tx.get(routeKey)
    const sameRoute = active?.actor === actor && (active.platform ?? 'ios') === platform &&
      (platform !== 'ios' || (active.registrationId === route.registrationId &&
        (active.activityVersion ?? 0) === (route.activityVersion ?? 0) &&
        (route.activityVersion !== 2 || active.environment === environment)))
    if (body.meetingAction === 'unbind') {
      if (await tx.get(challengeKey)) await tx.remove(challengeKey)
      if (sameRoute) await tx.remove(routeKey)
      return { registered: false }
    }
    if (sameRoute) {
      if (route.activityVersion === 2 && route.activityDisabled !== true) {
        if (body.activityStartToken != null) {
          record.activityStartToken = activityAPNS.encryptToken(body.activityStartToken,
            config.NUWAX_ACTIVITY_TOKEN_KEY, activityScope(tenant, actor, route))
          if (!record.activityStartToken) return { invalidToken: true }
        } else {
          record.activityStartToken = active.activityStartToken
        }
        if (!record.activityStartToken) return { invalidToken: true }
      }
      await tx.set(routeKey, record, Date.now() + BINDING_TTL)
      return { registered: true }
    }
    // HarmonyOS has no guarantee that a data-only transmission reaches the app, so the
    // possession challenge cannot complete there. Register directly instead: a ring still has
    // to name this device's user (`calleeId`) and come from an IM-approved inviter, so knowing
    // another device's CID is not enough to make it ring.
    if (platform === 'harmonyos' && (!active || active.actor === actor)) {
      await tx.set(routeKey, record, Date.now() + BINDING_TTL)
      return { registered: true }
    }
    const challenge = await tx.get(challengeKey)
    if (body.meetingAction === 'confirm') {
      if (typeof body.nonce !== 'string' || !/^[0-9a-f]{48}$/.test(body.nonce) ||
          challenge?.proof !== hash(body.nonce)) return { rejected: true }
      if (route.activityVersion === 2 && route.activityDisabled !== true) {
        record.activityStartToken = activityAPNS.encryptToken(body.activityStartToken,
          config.NUWAX_ACTIVITY_TOKEN_KEY, activityScope(tenant, actor, route))
        if (!record.activityStartToken) return { invalidToken: true }
      }
      await tx.set(routeKey, record, Date.now() + BINDING_TTL)
      await tx.remove(challengeKey)
      return { registered: true }
    }
    if (challenge || await tx.get(rateKey)) return { registered: false }
    await tx.set(rateKey, {}, Date.now() + 3000)
    await tx.set(challengeKey, { proof: hash(nonce) }, Date.now() + 20_000)
    return { sendChallenge: true }
  })
  // 排查「登记行有没有能力位」：一次 bind/confirm 只打一行，不含账号、cid 之外的身份信息。
  console.log('[push-send] meeting bind', JSON.stringify({
    cid, platform, nativeRing: route.nativeRing === true,
    registered: result.registered === true, challenge: result.sendChallenge === true,
  }))
  if (result.rejected) return error(403, 'Device proof expired')
  if (result.invalidToken) return error(400, 'Invalid activity registration')
  if (!result.sendChallenge) return ok({ registered: result.registered })

  // Online-only ordinary transmission. Learning a CID from another device does not
  // let a caller read its nonce. Never use a VoIP push for a registration challenge.
  const delivery = await push.request({
    method: 'POST',
    module: '/push/single/cid',
    requestData: {
      request_id: hash(nonce).slice(0, 32),
      audience: { cid: [cid] },
      settings: { ttl: -1, strategy: { ios: 4 } },
      push_message: { transmission: JSON.stringify({
        unipush_version: '2.0', payload: {
          type: 'meeting-push-bind', inviteId: nonce, cid, platform,
          registrationId: route.registrationId ?? '', pushEnvironment,
        },
      }) },
    },
  })
  if (delivery?.errCode !== 0) return error(502, 'Device challenge not accepted')
  return ok({ registered: false })
}

function meetingFields(body) {
  const roomName = typeof body.roomName === 'string' ? body.roomName.trim() : ''
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(roomName) || !inviteId(body.inviteId) ||
      !Array.isArray(body.userIds) || !body.userIds.length || body.userIds.length > 50 ||
      !body.userIds.every(id) || !['audio', 'video'].includes(body.mediaType)) return null
  const title = typeof body.title === 'string' ? body.title.trim().replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').slice(0, 80) : ''
  const passcode = typeof body.passcode === 'string' && /^[0-9]{4,6}$/.test(body.passcode) ? body.passcode : ''
  return { roomName, title, passcode, mediaType: body.mediaType, groupCall: body.groupCall === true }
}

/**
 * Event invites ring through a push that carries no conversation/message coordinates, so every
 * platform validates the invitation from the payload alone (see the native receivers).
 */
function meetingRingBody(cid, route, invitation, calleeId) {
  const payload = withSenderAvatar({
    type: 'voip', scene: 'meeting', inviteSource: 'signal', calleeId,
    callId: invitation.inviteId, inviteId: invitation.inviteId, callerId: invitation.fromUserId,
    roomName: invitation.roomName, title: invitation.title || invitation.roomName,
    mediaType: invitation.mediaType, groupCall: invitation.groupCall === true,
    displayName: invitation.fromName,
    sendTime: invitation.sentAt, expiresAt: invitation.sentAt + INVITE_TTL,
    ...(invitation.passcode ? { passcode: invitation.passcode } : {}),
  }, invitation.fromAvatar)
  return {
    type: 'voip', push_clientid: cid,
    ...(route ? { callRoute: route } : {}),
    title: '会议邀请', content: '有人邀请你加入会议',
    payload,
  }
}

/**
 * Whether the bound device can take a native ring right now, or must fall back to a notice.
 *
 * ★无厂商通道的 Android（典型：国行三星）没有 `device_token`，厂商通话路由为空。
 *   这类设备在声明了 `nativeRing` 能力后改用个推透传（`android-getui`）投递原生来电：
 *   进程被划掉后靠 STICKY 锚点服务拉回来自建连接，原生桥把 signal 载荷直接送进来电界面；
 *   老客户端不声明能力 ⇒ 继续普通通知回退，不会收到「响不了也通知不了」的透传。
 */
async function routeForBinding(push, binding, environment) {
  const cid = binding.cid
  const platform = binding.platform ?? 'ios'
  if (platform === 'ios') return iosCallRouteForCid(cid, { [cid]: binding }, environment)
  if (platform === 'harmonyos') return { cid, platform: 'harmonyos', transport: 'harmony-huawei' }
  const getuiRoute = binding.nativeRing === true
    ? { cid, platform: 'android', transport: 'android-getui' }
    : null
  if (typeof push.getClientDetailByCid !== 'function') return getuiRoute
  let detail = null
  try {
    const result = await push.getClientDetailByCid(cid)
    const valid = result?.data?.validCids
    detail = valid && typeof valid === 'object' && !Array.isArray(valid) ? valid[cid] : null
  } catch (_) { return getuiRoute }
  const token = typeof detail?.device_token === 'string' ? detail.device_token.trim() : ''
  if (token === '') return getuiRoute
  const brand = typeof detail?.brand === 'string' ? detail.brand.trim().toLowerCase() : ''
  // 有厂商 token 但品牌不在通话能力表里（如三星带 token）同样可以走个推透传。
  return androidCallRouteForCid(cid, brand, detail?.phone_type) ?? getuiRoute
}

async function publishInvites(store, tenant, calleeId, invitation, send, environment, push, pushEnvironment, activityEnabled, config) {
  const handledKey = tenant + ':handled:' + invitation.inviteId + ':' + calleeId
  if (await store.get(handledKey)) return 0
  const bindings = await store.routes(tenant, calleeId)
  const sent = await Promise.all(bindings.map(async binding => {
    try {
      const { cid } = binding
      if (await store.get(handledKey)) return 0
      if (activityEnabled && binding.platform === 'ios' && binding.activityVersion === 2 && binding.activityDisabled !== true) {
        const now = Date.now()
        const ios = startOptions({ kind: 'meeting', identifier: invitation.inviteId,
          title: '会议邀请', subtitle: '有人邀请你加入会议', expiresAt: invitation.sentAt + INVITE_TTL }, now)
        if (!ios) return 0
        const token = activityAPNS.decryptToken(binding.activityStartToken, config.NUWAX_ACTIVITY_TOKEN_KEY,
          activityScope(tenant, calleeId, binding))
        const requestId = hash(JSON.stringify(['apns-activity-start', cid, invitation.inviteId])).slice(0, 32)
        const result = await activityAPNS.sendActivity({ token, environment: binding.environment,
          teamId: config.NUWAX_APNS_TEAM_ID, keyId: config.NUWAX_APNS_KEY_ID,
          privateKey: typeof config.NUWAX_APNS_PRIVATE_KEY === 'string'
            ? config.NUWAX_APNS_PRIVATE_KEY.replace(/\\n/g, '\n') : '',
          bundleId: config.NUWAX_APNS_BUNDLE_ID, aps: ios.aps, requestId })
        console.log('[push-send] activity start', JSON.stringify({
          status: result.status, accepted: result.ok, tokenPresent: token !== null,
        }))
        if (result.ok) return 1
        return (await send(meetingRingBody(cid, null, invitation, calleeId), null, null)).errCode === 0 ? 1 : 0
      }
      if (activityEnabled && binding.platform === 'ios' && binding.activityVersion === 1) {
        const now = Date.now()
        const ios = startOptions({ kind: 'meeting', identifier: invitation.inviteId,
          title: '会议邀请', subtitle: '有人邀请你加入会议', expiresAt: invitation.sentAt + INVITE_TTL }, now)
        if (!ios) return 0
        const body = meetingRingBody(cid, null, invitation, calleeId)
        const route = { cid, platform: 'ios', transport: 'ios-live-activity' }
        const requestId = hash(JSON.stringify(['activity-start', cid, invitation.inviteId])).slice(0, 32)
        const activity = { requestId, payload: { callId: invitation.inviteId, scene: 'meeting' },
          settings: { ttl: Math.max(1, Math.min(5000, invitation.sentAt + INVITE_TTL - now)) }, options: { ios } }
        const result = await send(body, route, activity)
        // Sender acceptance is not delivery; only fall back on an immediate failure.
        if (result?.errCode === 0) return 1
        return (await send(body, null, null)).errCode === 0 ? 1 : 0
      }
      // A new activity-only client must never be sent an obsolete PushKit push,
      // including when the feature flag is disabled.
      const route = binding.platform === 'ios' && [1, 2].includes(binding.activityVersion)
        ? null : await routeForBinding(push, binding, environment)
      // 每次邀请对每台登记设备打一行：一眼看出是「没有能力位」还是「走错路由」。
      console.log('[push-send] meeting binding', JSON.stringify({
        cid, platform: binding.platform ?? 'ios', nativeRing: binding.nativeRing === true,
        transport: route?.transport ?? null,
      }))
      const body = meetingRingBody(cid, route, invitation, calleeId)
      const native = route ? prepareNativeVoip(body, Date.now(), pushEnvironment) : null
      if (native?.expired) return 0
      // No usable native route (vendor without call capability, lookup failure, incomplete
      // payload): still deliver a notification so the invite is not silently dropped.
      if (!route || !native || native.error || native.notificationOnly) {
        return (await send(body, null, null)).errCode === 0 ? 1 : 0
      }
      return (await send(body, route, native)).errCode === 0 ? 1 : 0
    } catch (_) { return 0 }
  }))
  return sent.reduce((sum, count) => sum + count, 0)
}

async function sendMeeting(cloud, store, tenant, actor, user, authorization, origin, body, send, environment, push, pushEnvironment, activityEnabled, config) {
  const fields = meetingFields(body)
  if (!fields) return error(400, 'Invalid meeting invitation')
  const inviteId = 'mc-' + hash(tenant + ':' + actor + ':' + body.inviteId).slice(0, 32)
  const key = tenant + ':invite:' + inviteId
  const reservation = await store.atomic(async tx => {
    const previous = await tx.get(key)
    if (previous) return { previous }
    await tx.set(key, {}, Date.now() + 12_000)
    return { reserved: true }
  })
  if (!reservation.reserved) {
    return reservation.previous.result ? ok(reservation.previous.result) : error(409, 'Meeting invitation is being sent')
  }
  // The caller-facing API accepts strings. Only this fixed IM endpoint receives
  // numeric ID literals, after each value has been checked against the int64 range.
  const requested = [...new Set(body.userIds)]
  const imBody = '{"userIds":[' + requested.join(',') + '],' + JSON.stringify({ ...fields, inviteId }).slice(1)
  const response = await callIm(origin, cloud, authorization, '/calls/meeting-invite', imBody)
  if (response.code !== '0000') return response
  const result = response.data
  if (result?.inviteId !== inviteId || !Array.isArray(result.invitedUserIds) || !Array.isArray(result.rejectedUserIds) ||
      !Number.isSafeInteger(result.sentAt) || Math.abs(result.sentAt - Date.now()) > INVITE_TTL) return error(502, 'Invalid IM invitation response')
  result.invitedUserIds = result.invitedUserIds.map(String)
  result.rejectedUserIds = result.rejectedUserIds.map(String)
  if (![...result.invitedUserIds, ...result.rejectedUserIds].every(value => requested.includes(value))) {
    return error(502, 'Invalid IM recipient response')
  }
  const invitation = {
    ...fields, inviteId, sentAt: result.sentAt, fromUserId: actor,
    fromName: typeof user.nickName === 'string' ? user.nickName.slice(0, 80) : '',
    fromAvatar: typeof user.avatar === 'string' ? user.avatar.slice(0, 256) : '',
  }
  const record = { invitation, result }
  const deadline = result.sentAt + INVITE_TTL
  result.pushDevices = 0
  await store.set(key, record, deadline)
  // Bound fan-out to avoid opening hundreds of parallel requests to the push provider.
  for (let i = 0; i < result.invitedUserIds.length && Date.now() < deadline; i += 8) {
    const deliveries = await Promise.all(result.invitedUserIds.slice(i, i + 8).map(callee =>
      publishInvites(store, tenant, callee, invitation, send, environment, push, pushEnvironment, activityEnabled, config).catch(() => 0)))
    result.pushDevices += deliveries.reduce((sum, count) => sum + count, 0)
  }
  await store.set(key, record, deadline)
  return ok(result)
}

async function receiveMeeting(cloud, store, tenant, actor, authorization, origin, body, send, activityEnabled, config) {
  if (!cloudId(body.inviteId)) return error(404, 'Invitation unavailable')
  const record = await store.get(tenant + ':invite:' + body.inviteId)
  if (!record?.invitation || !record.result.invitedUserIds.includes(actor)) return error(404, 'Invitation unavailable')
  const handled = tenant + ':handled:' + body.inviteId + ':' + actor
  if (body.meetingAction === 'lookup') {
    if (await store.get(handled)) return error(404, 'Invitation unavailable')
    return ok(record.invitation)
  }
  const { invitation } = record
  await store.set(handled, {}, record.expiresAt)
  const result = await callIm(origin, cloud, authorization, '/calls/meeting-invite-handled',
    JSON.stringify({ inviteId: body.inviteId, roomName: invitation.roomName }))
  if (activityEnabled) {
    const bindings = await store.routes(tenant, actor)
    await Promise.all(bindings.filter(binding => binding.platform === 'ios' && binding.activityVersion === 2).map(async binding => {
      try {
        const update = await store.get(tenant + ':activity:' + invitation.inviteId + ':' + binding.cid)
        if (!update || update.actor !== actor || update.registrationId !== binding.registrationId) return
        const token = activityAPNS.decryptToken(update.activityToken, config.NUWAX_ACTIVITY_TOKEN_KEY,
          activityUpdateScope(tenant, actor, binding, invitation.inviteId))
        const ios = endOptions({ kind: 'meeting', identifier: invitation.inviteId,
          title: '会议邀请', subtitle: '邀请已处理' })
        if (!token || !ios) return
        await activityAPNS.sendActivity({ token, environment: binding.environment,
          teamId: config.NUWAX_APNS_TEAM_ID, keyId: config.NUWAX_APNS_KEY_ID,
          privateKey: typeof config.NUWAX_APNS_PRIVATE_KEY === 'string'
            ? config.NUWAX_APNS_PRIVATE_KEY.replace(/\\n/g, '\n') : '',
          bundleId: config.NUWAX_APNS_BUNDLE_ID, aps: ios.aps,
          requestId: hash(JSON.stringify(['apns-activity-end', binding.cid, invitation.inviteId])).slice(0, 32) })
      } catch (_) { /* best effort; the business handled event remains authoritative */ }
    }))
    await Promise.all(bindings.filter(binding => binding.platform === 'ios' && binding.activityVersion === 1).map(async binding => {
      try {
        const ios = endOptions({ kind: 'meeting', identifier: invitation.inviteId,
          title: '会议邀请', subtitle: '邀请已处理' })
        if (!ios) return
        const route = { cid: binding.cid, platform: 'ios', transport: 'ios-live-activity' }
        const requestId = hash(JSON.stringify(['activity-end', binding.cid, invitation.inviteId])).slice(0, 32)
        const event = { requestId, payload: { callId: invitation.inviteId, scene: 'meeting' },
          settings: { ttl: 5000 }, options: { ios } }
        await send(meetingRingBody(binding.cid, null, invitation, actor), route, event)
      } catch (_) { /* best effort; the business handled event remains authoritative */ }
    }))
  }
  return result
}

exports.handleMeetingRequest = async function (cloud, push, config, event, body, send) {
  // 测试会议邀请默认开放，可通过 NUWAX_MEETING_INVITE_ENABLED=0 关闭。
  if (config.NUWAX_MEETING_INVITE_ENABLED === '0') return error(503, 'Meeting invitations disabled')
  if (body.meetingAction === 'capabilities') return ok({ enabled: true })
  const headers = event.headers || {}
  const authorization = headers.authorization || headers.Authorization
  if (typeof authorization !== 'string' || !/^Bearer [^\s]{1,8192}$/i.test(authorization)) return error(401, 'Authentication required')
  try {
    const identity = await callIm(TEST_IM_ORIGIN, cloud, authorization, '/users/me')
    if (identity.code !== '0000') return identity
    const actor = String(identity.data?.userId ?? '')
    const tenant = String(identity.data?.tenantId ?? '')
    if (!id(actor) || !id(tenant)) return error(403, 'Invalid IM identity')
    const environment = apnsEnvironmentFor(config)
    const store = meetingStore(cloud)
    switch (body.meetingAction) {
      case 'bind':
      case 'confirm':
      case 'unbind':
        return await bindDevice(store, push, tenant, actor, body, environment, PUSH_ENVIRONMENT, config)
      case 'activity-update':
        if (config.NUWAX_IOS_LIVE_ACTIVITY_ENABLED !== '1') return error(503, 'Live activities disabled')
        return await bindActivityUpdate(store, tenant, actor, body, environment, config)
      case 'send':
        return await sendMeeting(cloud, store, tenant, actor, identity.data, authorization, TEST_IM_ORIGIN, body, send, environment, push, PUSH_ENVIRONMENT,
          config.NUWAX_IOS_LIVE_ACTIVITY_ENABLED === '1', config)
      case 'lookup':
      case 'handled':
        return await receiveMeeting(cloud, store, tenant, actor, authorization, TEST_IM_ORIGIN, body, send,
          config.NUWAX_IOS_LIVE_ACTIVITY_ENABLED === '1', config)
      default:
        return error(400, 'Unknown meeting action')
    }
  } catch (_) {
    return error(502, 'Meeting service unavailable')
  }
}
