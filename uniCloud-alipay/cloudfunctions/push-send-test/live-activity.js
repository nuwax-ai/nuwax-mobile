'use strict'

// Only server-validated invitations may reach these helpers. They construct a
// single Getui iOS route and deliberately do not accept arbitrary APNs options.
const { createHash } = require('crypto')

function coordinates(kind, identifier) {
  return (kind === 'call' || kind === 'meeting') &&
    typeof identifier === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(identifier)
}

function routeId(kind, identifier) {
  if (!coordinates(kind, identifier)) return null
  return 'la-' + createHash('sha256').update(kind + ':' + identifier, 'utf8').digest('hex')
}

function display(value) {
  return typeof value === 'string' ? value.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80) : ''
}

function startOptions({ kind, identifier, title, subtitle, expiresAt }, now = Date.now()) {
  if (!coordinates(kind, identifier) || !Number.isSafeInteger(now) ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= now) return null
  const safeTitle = display(title)
  const safeSubtitle = display(subtitle)
  if (!safeTitle || !safeSubtitle) return null
  return {
    type: 'liveactivity',
    payload: JSON.stringify({ kind, identifier }),
    aps: {
      timestamp: Math.floor(now / 1000),
      event: 'start',
      'attributes-type': 'NuwaxCallActivityAttributes',
      attributes: { identifier, kind },
      'content-state': { state: 'ringing', title: safeTitle, subtitle: safeSubtitle, startedAt: 0 },
      'stale-date': Math.floor(expiresAt / 1000),
      alert: { title: safeTitle, body: safeSubtitle, sound: 'default' },
    },
  }
}

function endOptions({ kind, identifier, title, subtitle }, now = Date.now()) {
  const laId = routeId(kind, identifier)
  const safeTitle = display(title)
  const safeSubtitle = display(subtitle)
  if (!laId || !Number.isSafeInteger(now) || !safeTitle || !safeSubtitle) return null
  return {
    type: 'liveactivity', laId,
    payload: JSON.stringify({ kind, identifier }),
    aps: {
      timestamp: Math.floor(now / 1000), event: 'end',
      'dismissal-date': Math.floor(now / 1000) - 1,
      'content-state': { state: 'ended', title: safeTitle, subtitle: safeSubtitle, startedAt: 0 },
    },
  }
}

module.exports = { routeId, startOptions, endOptions }
