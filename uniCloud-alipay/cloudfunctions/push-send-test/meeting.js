'use strict'

const { createHash, randomBytes } = require('crypto')
const { androidCallRouteForCid, iosCallRouteForCid, prepareNativeVoip, withSenderAvatar } = require('./voip')

const IM_ORIGIN = 'https://testagent.xspaceagi.com'
const { meetingStore } = require('./meeting-store')
const TEST_SPACE = 'env-00jy72x2l4nj'
exports.TEST_SPACE = TEST_SPACE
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
// The deployed space decides the business environment written into native ring payloads
// (the client drops pushes from the other one). Test space → `test`, anything else → `production`,
// so copying this function to the production space needs no extra configuration.
const pushEnvironmentFor = spaceId => spaceId === TEST_SPACE ? 'test' : 'production'
const hash = value => createHash('sha256').update(value).digest('hex')
const ok = data => ({ code: '0000', data })
const error = (errCode, errMsg) => ({ errCode, errMsg })

// Parse IM's int64 numeric literals before JSON.parse can round them. Leave quoted text,
// fractions and exponents intact. The platform may also serialize longs as strings.
function parseIm(text) {
  return JSON.parse(text.replace(/"(?:[^"\\]|\\[\s\S])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    token => /^-?\d{16,}$/.test(token) ? JSON.stringify(token) : token))
}

async function callIm(cloud, authorization, path, body) {
  const response = await cloud.httpclient.request(IM_ORIGIN + '/api/instant-message' + path, {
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
        body.environment !== environment) return null
    return { cid: body.cid, platform, registrationId: body.registrationId }
  }
  return { cid: body.cid, platform }
}

async function bindDevice(store, push, tenant, actor, body, environment, pushEnvironment) {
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
      (platform !== 'ios' || active.registrationId === route.registrationId)
    if (body.meetingAction === 'unbind') {
      if (await tx.get(challengeKey)) await tx.remove(challengeKey)
      if (sameRoute) await tx.remove(routeKey)
      return { registered: false }
    }
    if (sameRoute) {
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
      await tx.set(routeKey, record, Date.now() + BINDING_TTL)
      await tx.remove(challengeKey)
      return { registered: true }
    }
    if (challenge || await tx.get(rateKey)) return { registered: false }
    await tx.set(rateKey, {}, Date.now() + 3000)
    await tx.set(challengeKey, { proof: hash(nonce) }, Date.now() + 20_000)
    return { sendChallenge: true }
  })
  if (result.rejected) return error(403, 'Device proof expired')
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

/** Whether the bound device can take a native ring right now, or must fall back to a notice. */
async function routeForBinding(push, binding, environment) {
  const cid = binding.cid
  const platform = binding.platform ?? 'ios'
  if (platform === 'ios') return iosCallRouteForCid(cid, { [cid]: binding }, environment)
  if (platform === 'harmonyos') return { cid, platform: 'harmonyos', transport: 'harmony-huawei' }
  if (typeof push.getClientDetailByCid !== 'function') return null
  let detail = null
  try {
    const result = await push.getClientDetailByCid(cid)
    const valid = result?.data?.validCids
    detail = valid && typeof valid === 'object' && !Array.isArray(valid) ? valid[cid] : null
  } catch (_) { return null }
  const token = typeof detail?.device_token === 'string' ? detail.device_token.trim() : ''
  if (token === '') return null
  const brand = typeof detail?.brand === 'string' ? detail.brand.trim().toLowerCase() : ''
  return androidCallRouteForCid(cid, brand, detail?.phone_type)
}

async function publishInvites(store, tenant, calleeId, invitation, send, environment, push, pushEnvironment) {
  const handledKey = tenant + ':handled:' + invitation.inviteId + ':' + calleeId
  if (await store.get(handledKey)) return 0
  const bindings = await store.routes(tenant, calleeId)
  const sent = await Promise.all(bindings.map(async binding => {
    try {
      const { cid } = binding
      if (await store.get(handledKey)) return 0
      const route = await routeForBinding(push, binding, environment)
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

async function sendMeeting(cloud, store, tenant, actor, user, authorization, body, send, environment, push, pushEnvironment) {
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
  const response = await callIm(cloud, authorization, '/calls/meeting-invite', imBody)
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
      publishInvites(store, tenant, callee, invitation, send, environment, push, pushEnvironment).catch(() => 0)))
    result.pushDevices += deliveries.reduce((sum, count) => sum + count, 0)
  }
  await store.set(key, record, deadline)
  return ok(result)
}

async function receiveMeeting(cloud, store, tenant, actor, authorization, body) {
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
  return callIm(cloud, authorization, '/calls/meeting-invite-handled',
    JSON.stringify({ inviteId: body.inviteId, roomName: invitation.roomName }))
}

exports.handleMeetingRequest = async function (cloud, push, config, event, body, spaceId, send) {
  if (spaceId !== TEST_SPACE || config.NUWAX_MEETING_INVITE_ENABLED === '0') return error(503, 'Meeting invitations disabled')
  if (body.meetingAction === 'capabilities') return ok({ enabled: true })
  const headers = event.headers || {}
  const authorization = headers.authorization || headers.Authorization
  if (typeof authorization !== 'string' || !/^Bearer [^\s]{1,8192}$/i.test(authorization)) return error(401, 'Authentication required')
  try {
    const identity = await callIm(cloud, authorization, '/users/me')
    if (identity.code !== '0000') return identity
    const actor = String(identity.data?.userId ?? '')
    const tenant = String(identity.data?.tenantId ?? '')
    if (!id(actor) || !id(tenant)) return error(403, 'Invalid IM identity')
    const environment = config.NUWAX_VOIP_IOS_APNS_ENVIRONMENT || 'development'
    const pushEnvironment = pushEnvironmentFor(spaceId)
    const store = meetingStore(cloud)
    switch (body.meetingAction) {
      case 'bind':
      case 'confirm':
      case 'unbind':
        return await bindDevice(store, push, tenant, actor, body, environment, pushEnvironment)
      case 'send':
        return await sendMeeting(cloud, store, tenant, actor, identity.data, authorization, body, send, environment, push, pushEnvironment)
      case 'lookup':
      case 'handled':
        return await receiveMeeting(cloud, store, tenant, actor, authorization, body)
      default:
        return error(400, 'Unknown meeting action')
    }
  } catch (_) {
    return error(502, 'Meeting service unavailable')
  }
}
