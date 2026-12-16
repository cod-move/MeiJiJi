import { afterEach, describe, expect, it } from 'vitest'
import { MemoryStorage, SqliteStorage, type Storage } from '../src'

const backends: Array<[string, () => Storage]> = [
  ['MemoryStorage', () => new MemoryStorage()],
  ['SqliteStorage', () => new SqliteStorage(':memory:')],
]

describe.each(backends)('%s', (_name, create) => {
  let storage: Storage
  afterEach(async () => {
    await storage.close()
  })

  it('kv 读写、覆盖、删除', async () => {
    storage = create()
    await storage.init()
    await storage.kvSet('ns', 'a', { x: 1 }, null)
    expect(await storage.kvGet('ns', 'a', 0)).toEqual({ x: 1 })
    expect(await storage.kvGet('other', 'a', 0)).toBeUndefined()
    await storage.kvSet('ns', 'a', [1, 2], null)
    expect(await storage.kvGet('ns', 'a', 0)).toEqual([1, 2])
    await storage.kvDelete('ns', 'a')
    expect(await storage.kvGet('ns', 'a', 0)).toBeUndefined()
  })

  it('kv 过期', async () => {
    storage = create()
    await storage.init()
    await storage.kvSet('ns', 'a', 1, 100)
    await storage.kvSet('ns', 'b', 2, 200)
    expect(await storage.kvGet('ns', 'a', 99)).toBe(1)
    expect(await storage.kvGet('ns', 'a', 100)).toBeUndefined()
    expect(await storage.kvPurgeExpired(200)).toBe(1)
  })

  it('任务按时间取出', async () => {
    storage = create()
    await storage.init()
    const job = { botId: 'b', pluginId: 'p', name: 'n', payload: { a: 1 } }
    await storage.jobInsert({ ...job, id: '2', runAt: 200 })
    await storage.jobInsert({ ...job, id: '1', runAt: 100 })
    await storage.jobInsert({ ...job, id: '3', runAt: 300 })
    const due = await storage.jobsDue(250, 10)
    expect(due.map((j) => j.id)).toEqual(['1', '2'])
    expect(due[0]?.payload).toEqual({ a: 1 })
    await storage.jobDelete('1')
    expect((await storage.jobsDue(250, 10)).map((j) => j.id)).toEqual(['2'])
  })
})
