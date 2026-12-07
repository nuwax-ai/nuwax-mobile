'use strict'

const { createHash } = require('crypto')

const COLLECTION = 'nuwax-meeting-push-test'
const documentId = key => createHash('sha256').update(key).digest('hex').slice(0, 32)

function records(collection) {
  const reference = key => collection.doc(documentId(key))
  return {
    async get(key) {
      const { data } = await reference(key).get()
      const row = Array.isArray(data) ? data[0] : data
      return row?.expiresAt > Date.now() ? row : null
    },
    set(key, row, expiresAt) {
      return reference(key).set({ ...row, expiresAt })
    },
    remove(key) {
      return reference(key).remove()
    },
  }
}

exports.meetingStore = function (cloud) {
  const db = cloud.database()
  const collection = db.collection(COLLECTION)
  return {
    ...records(collection),
    async atomic(operation) {
      const transaction = await db.startTransaction()
      try {
        const result = await operation(records(transaction.collection(COLLECTION)))
        await transaction.commit()
        return result
      } catch (error) {
        await transaction.rollback().catch(() => {})
        throw error
      }
    },
    async routes(tenant, actor) {
      const { data } = await collection.where({ kind: 'route', tenant, actor, expiresAt: db.command.gt(Date.now()) })
        .orderBy('expiresAt', 'desc').limit(16).get()
      return data
    },
    async iosActivityRoute(cid, actor) {
      const { data } = await collection.where({ kind: 'route', cid, actor, platform: 'ios', activityVersion: 2,
        environment: 'development', expiresAt: db.command.gt(Date.now()) }).limit(2).get()
      return data.length === 1 ? data[0] : null
    },
    async prune() {
      const expired = db.command.lte(Date.now())
      const { data } = await collection.where({ expiresAt: expired }).field({ _id: true }).limit(500).get()
      if (data.length) {
        await collection.where({ _id: db.command.in(data.map(row => row._id)), expiresAt: expired }).remove()
      }
    },
  }
}
