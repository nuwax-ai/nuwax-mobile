'use strict'

// Test-only direct APNs transport. Credentials are read from the cloud function
// environment; neither credentials nor device tokens belong in logs or payloads.
const crypto = require('crypto')
const http2 = require('http2')

function encryptionKey(value) {
  if (typeof value !== 'string' || !/^[0-9a-fA-F]{64}$/.test(value)) return null
  return Buffer.from(value, 'hex')
}

function validToken(value) {
  return typeof value === 'string' && /^[0-9a-f]{64,512}$/.test(value) && value.length % 2 === 0
}

function encryptToken(token, keyValue, scope) {
  const key = encryptionKey(keyValue)
  if (!key || !validToken(token) || typeof scope !== 'string' || !scope) return null
  const nonce = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from(scope, 'utf8'))
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])
  return [nonce, cipher.getAuthTag(), ciphertext].map(value => value.toString('base64')).join('.')
}

function decryptToken(value, keyValue, scope) {
  const key = encryptionKey(keyValue)
  if (!key || typeof value !== 'string' || typeof scope !== 'string' || !scope) return null
  const parts = value.split('.')
  if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9+/]+={0,2}$/.test(part))) return null
  try {
    const [nonce, tag, ciphertext] = parts.map(part => Buffer.from(part, 'base64'))
    if (nonce.length !== 12 || tag.length !== 16 || ciphertext.length > 512) return null
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce)
    decipher.setAAD(Buffer.from(scope, 'utf8'))
    decipher.setAuthTag(tag)
    const token = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
    return validToken(token) ? token : null
  } catch (_) { return null }
}

function signedProviderToken(teamId, keyId, privateKey, now) {
  if (!/^[A-Z0-9]{10}$/.test(teamId) || !/^[A-Z0-9]{10}$/.test(keyId) ||
      typeof privateKey !== 'string' || !Number.isSafeInteger(now)) return null
  try {
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
    const input = encode({ alg: 'ES256', kid: keyId }) + '.' + encode({ iss: teamId, iat: Math.floor(now / 1000) })
    const signature = crypto.sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' })
    return input + '.' + signature.toString('base64url')
  } catch (_) { return null }
}

async function sendActivity({ token, environment, teamId, keyId, privateKey, bundleId, aps, requestId, timeoutMs = 7000 }, connect = http2.connect) {
  const bearer = signedProviderToken(teamId, keyId, privateKey, Date.now())
  if (!bearer || !validToken(token) || !['development', 'production'].includes(environment) ||
      typeof bundleId !== 'string' || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(bundleId) ||
      !aps || typeof aps !== 'object' || !['start', 'update', 'end'].includes(aps.event) ||
      typeof requestId !== 'string' || !/^[0-9a-f]{32}$/.test(requestId)) return { ok: false, status: 0 }
  const payload = JSON.stringify({ aps })
  if (Buffer.byteLength(payload) > 4096) return { ok: false, status: 0 }
  const apnsId = requestId.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5')
  const endpoint = environment === 'development' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com'
  return new Promise(resolve => {
    let connection, request, finished = false, status = 0
    const finish = () => {
      if (finished) return
      finished = true
      if (request) request.close()
      if (connection) connection.close()
      resolve({ ok: status === 200, status })
    }
    try {
      connection = connect(endpoint)
      connection.on('error', finish)
      connection.setTimeout(timeoutMs, finish)
      request = connection.request({
        ':method': 'POST', ':path': '/3/device/' + token,
        authorization: 'bearer ' + bearer,
        'apns-topic': bundleId + '.push-type.liveactivity',
        'apns-push-type': 'liveactivity', 'apns-priority': '10',
        'apns-expiration': '0', 'apns-id': apnsId,
      })
      request.on('response', headers => { status = Number(headers[':status']) || 0 })
      request.on('error', finish)
      request.on('data', () => {})
      request.on('end', finish)
      request.end(payload)
    } catch (_) { finish() }
  })
}

module.exports = { validToken, encryptToken, decryptToken, signedProviderToken, sendActivity }
