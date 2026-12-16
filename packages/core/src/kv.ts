import type { KvStore, PluginKv } from '@tgp/sdk'
import type { Storage } from './storage/types'

export type Clock = () => number

export function createKvStore(storage: Storage, ns: string, clock: Clock): KvStore {
  return {
    async get<T>(key: string) {
      return (await storage.kvGet(ns, key, clock())) as T | undefined
    },
    async set(key, value, options) {
      if (value === undefined) throw new TypeError('kv.set 的 value 不能是 undefined，删除请用 kv.delete')
      const ttl = options?.ttl
      await storage.kvSet(ns, key, value, ttl && ttl > 0 ? clock() + ttl : null)
    },
    async delete(key) {
      await storage.kvDelete(ns, key)
    },
  }
}

/** 插件数据命名空间：data:<botId>:<pluginId>:<g|c:chatId|u:userId> */
export function createPluginKv(storage: Storage, botId: string, pluginId: string, clock: Clock): PluginKv {
  const base = `data:${botId}:${pluginId}`
  return {
    global: createKvStore(storage, `${base}:g`, clock),
    chat: (chatId) => createKvStore(storage, `${base}:c:${chatId}`, clock),
    user: (userId) => createKvStore(storage, `${base}:u:${userId}`, clock),
  }
}
