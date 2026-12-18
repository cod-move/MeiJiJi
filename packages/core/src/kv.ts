import type { KvStore, PluginKv } from '@meijiji/sdk'
import type { Storage } from './storage/types.ts'

export type Clock = () => number

export function createKvStore(storage: Storage, ns: string, clock: Clock): KvStore {
  const expiry = (ttl: number | undefined) => (ttl && ttl > 0 ? clock() + ttl : null)
  return {
    async get<T>(key: string) {
      return (await storage.kvGet(ns, key, clock())) as T | undefined
    },
    async set(key, value, options) {
      if (value === undefined) throw new TypeError('kv.set 的 value 不能是 undefined，删除请用 kv.delete')
      await storage.kvSet(ns, key, value, expiry(options?.ttl))
    },
    async delete(key) {
      await storage.kvDelete(ns, key)
    },
    async incr(key, options) {
      const by = options?.by ?? 1
      if (!Number.isSafeInteger(by)) throw new TypeError('kv.incr 的 by 必须是整数')
      return storage.kvIncr(ns, key, by, expiry(options?.ttl), clock())
    },
    async list<T>(options?: { prefix?: string }) {
      const all = await storage.kvList(ns, clock())
      const prefix = options?.prefix
      return (prefix ? all.filter((e) => e.key.startsWith(prefix)) : all) as Array<{ key: string; value: T }>
    },
    async setIfAbsent(key, value, options) {
      if (value === undefined) throw new TypeError('kv.setIfAbsent 的 value 不能是 undefined')
      return storage.kvSetIfAbsent(ns, key, value, expiry(options?.ttl), clock())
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
