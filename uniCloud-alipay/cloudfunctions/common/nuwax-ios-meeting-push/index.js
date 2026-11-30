'use strict'

const { createHash } = require('crypto')
const matches = (value, pattern) => typeof value === 'string' && pattern.exec(value)?.[0] === value
const registrationIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

// IM has already authenticated the recipients and supplied their current device registrations.
exports.sendSignalMeeting = async (body, manager, environment, pushEnvironment) => {
  const source = body.payload
  const now = Date.now()
  if (source.type !== 'voip' || source.scene !== 'meeting' ||
      !matches(source.inviteId, /^[A-Za-z0-9._-]{1,64}$/) || source.callId !== source.inviteId ||
      !matches(source.calleeId, /^[1-9][0-9]{0,18}$/) || BigInt(source.calleeId) > 9223372036854775807n ||
      !['audio', 'video'].includes(source.mediaType) || source.silent === true ||
      !Number.isSafeInteger(source.sendTime) || !Number.isSafeInteger(source.expiresAt) ||
      source.sendTime <= 0 || source.sendTime > now + 5_000 ||
      source.expiresAt !== source.sendTime + 60_000 ||
      !['development', 'production'].includes(environment)) {
    return { errCode: 400, errMsg: 'invalid iOS event meeting invitation' }
  }
  const ids = body.push_clientid
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 1000 ||
      !ids.every(cid => matches(cid, /^[A-Za-z0-9_-]{1,128}$/))) {
    return { errCode: 400, errMsg: 'invalid iOS meeting targets' }
  }

  const routes = source.iosVoip
  const targets = [...new Set(ids)]
  const results = await Promise.all(targets.map(async cid => {
    const registration = routes && Object.prototype.hasOwnProperty.call(routes, cid) ? routes[cid] : null
    if (!matches(registration?.registrationId, registrationIdPattern)) return { cid, errCode: 400 }
    const ttl = Math.min(5_000, source.expiresAt - Date.now())
    if (ttl <= 0) return { cid, errCode: 0, skipped: true }
    const payload = {
      type: 'voip', scene: 'meeting', inviteSource: 'signal', callId: source.inviteId,
      inviteId: source.inviteId, calleeId: source.calleeId, mediaType: source.mediaType,
      expiresAt: source.expiresAt, routeRegistrationId: registration.registrationId,
      pushEnvironment
    }
    const requestId = createHash('sha256')
      .update(JSON.stringify(['ios-meeting-signal', cid, registration.registrationId, source.inviteId]))
      .digest('hex').slice(0, 32)
    try {
      const result = await manager.sendMessage({
        push_clientid: [cid],
        title: '会议邀请',
        content: '有人邀请你加入会议',
        payload,
        force_notification: false,
        settings: { ttl, strategy: { ios: 2 } },
        options: { ios: { type: 'voip', payload: JSON.stringify(payload) } },
        request_id: requestId
      })
      return { cid, errCode: result?.errCode ?? -1, requestId }
    } catch {
      return { cid, errCode: -1, requestId }
    }
  }))
  return { errCode: results.some(result => result.errCode !== 0) ? 502 : 0, data: { results } }
}
