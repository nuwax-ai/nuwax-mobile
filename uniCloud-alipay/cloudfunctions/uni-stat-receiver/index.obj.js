const { createHash } = require('node:crypto')

const APP_ID = '__UNI__8BF05E4'
const ANDROID_PACKAGE = 'com.nuwax.app'
const CRASH_TABLE = 'uni-stat-app-crash-logs'
const ERROR_TABLE = 'uni-stat-error-logs'
const MAX_PAYLOAD_LENGTH = 1024 * 1024

function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}

function field(value, maxLength = 128) {
  return typeof value === 'string' ? value.slice(0, maxLength) : ''
}

function toDiagnostic(event, receivedAt) {
  const crash = String(event.lt) === '41'
  const errorMessage = field(crash ? event.log : event.em, MAX_PAYLOAD_LENGTH)
  if (!errorMessage.trim()) throw new Error('Empty diagnostic')

  const data = {
    appid: APP_ID,
    version: field(event.v),
    platform: 'android',
    channel: field(event.ch),
    device_id: field(crash ? event.did : event.uuid),
    sdk_version: field(event.mpsdk),
    error_msg: errorMessage,
    create_time: receivedAt,
  }

  if (crash) {
    Object.assign(data, {
      device_net: field(event.net),
      device_os: field(event.os),
      device_os_name: 'android',
      device_os_version: field(event.sv),
      device_vendor: field(event.brand),
      device_model: field(event.md),
      device_is_root: Number(event.root) === 1 ? 1 : 0,
      package_name: ANDROID_PACKAGE,
      package_version: field(event.pv),
    })
  } else {
    Object.assign(data, {
      os: 'android',
      error_hash: hash(errorMessage),
      page_url: field(event.url, 255).split('?')[0],
    })
  }

  return {
    table: crash ? CRASH_TABLE : ERROR_TABLE,
    id: hash(JSON.stringify([event.lt, data.device_id, data.version, errorMessage, field(String(event.t ?? ''))])).slice(0, 32),
    data,
  }
}

module.exports = {
  async report(params = {}) {
    const clientInfo = this.getClientInfo()
    if (clientInfo.appId !== APP_ID) return { code: 403, msg: 'Unsupported application' }
    if (typeof params.requests !== 'string' || params.requests.length > MAX_PAYLOAD_LENGTH) {
      return { code: 400, msg: 'Invalid report' }
    }

    let records
    try {
      const events = JSON.parse(params.requests)
      if (!Array.isArray(events) || events.length > 50) return { code: 400, msg: 'Invalid batch' }
      const receivedAt = Date.now()
      const diagnostics = events.filter(event => event != null &&
        (String(event.lt) === '31' || String(event.lt) === '41'))
      if (diagnostics.some(event => event.ak !== APP_ID || event.p !== 'a' ||
        (String(event.lt) === '41' && event.pn !== ANDROID_PACKAGE))) {
        return { code: 403, msg: 'Unsupported diagnostic source' }
      }
      records = diagnostics.map(event => toDiagnostic(event, receivedAt))
    } catch (_error) {
      return { code: 400, msg: 'Invalid diagnostic' }
    }

    if (records.length === 0) return { code: 0, count: 0 }
    const database = uniCloud.database()
    for (const { table, id, data } of records) {
      await database.collection(table).doc(id).set(data)
    }
    return { code: 0, count: records.length }
  },
}
