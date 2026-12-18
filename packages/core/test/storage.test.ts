// core 不能依赖 @meijiji/testing（会循环依赖），直接引用源码

import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { sharedPgliteStorage } from '../../testing/src/pglite'
import { MemoryStorage, PostgresStorage, SqliteStorage, type Storage } from '../src'

// 第一次启动 PGlite 要十几秒
beforeAll(() => sharedPgliteStorage(), 120_000)

const backends: Array<[string, () => Storage | Promise<Storage>]> = [
  ['MemoryStorage', () => new MemoryStorage()],
  ['SqliteStorage', () => new SqliteStorage(':memory:')],
  ['PostgresStorage', () => sharedPgliteStorage()],
]

// PGlite 每个测试都要清空并重建表，机器忙时会超过默认的 5 秒
describe.each(backends)('%s', { timeout: 30_000 }, (_name, create) => {
  let storage: Storage
  const open = async () => {
    storage = await create()
    await storage.init()
    return storage
  }
  afterEach(async () => {
    await storage.close()
  })

  it('kv 读写、覆盖、删除', async () => {
    await open()
    await storage.kvSet('ns', 'a', { x: 1 }, null)
    expect(await storage.kvGet('ns', 'a', 0)).toEqual({ x: 1 })
    expect(await storage.kvGet('other', 'a', 0)).toBeUndefined()
    await storage.kvSet('ns', 'a', [1, 2], null)
    expect(await storage.kvGet('ns', 'a', 0)).toEqual([1, 2])
    await storage.kvDelete('ns', 'a')
    expect(await storage.kvGet('ns', 'a', 0)).toBeUndefined()
  })

  it('kv 过期', async () => {
    await open()
    await storage.kvSet('ns', 'a', 1, 100)
    await storage.kvSet('ns', 'b', 2, 200)
    expect(await storage.kvGet('ns', 'a', 99)).toBe(1)
    expect(await storage.kvGet('ns', 'a', 100)).toBeUndefined()
    // 内存和 SQLite 读到过期的键时会顺手删掉，所以只检查清理后的状态
    expect(await storage.kvPurgeExpired(200)).toBeGreaterThanOrEqual(1)
    expect(await storage.kvList('ns', 0)).toEqual([])
  })

  it('kv 列出命名空间，跳过过期的，按键排序', async () => {
    await open()
    await storage.kvSet('ns', 'b', 2, null)
    await storage.kvSet('ns', 'a', { x: 1 }, null)
    await storage.kvSet('ns', 'B', 0, null)
    await storage.kvSet('ns', 'old', 3, 50)
    await storage.kvSet('other', 'c', 4, null)
    expect(await storage.kvList('ns', 100)).toEqual([
      { key: 'B', value: 0 },
      { key: 'a', value: { x: 1 } },
      { key: 'b', value: 2 },
    ])
    expect(await storage.kvList('none', 0)).toEqual([])
  })

  it('kvSetIfAbsent：只有不存在或已过期时写入', async () => {
    await open()
    expect(await storage.kvSetIfAbsent('lock', 'a', 1, 100, 0)).toBe(true)
    expect(await storage.kvSetIfAbsent('lock', 'a', 2, 100, 50)).toBe(false)
    expect(await storage.kvGet('lock', 'a', 50)).toBe(1)
    // 过期后可以重新抢到
    expect(await storage.kvSetIfAbsent('lock', 'a', 3, null, 100)).toBe(true)
    expect(await storage.kvGet('lock', 'a', 1000)).toBe(3)
    expect(await storage.kvSetIfAbsent('lock', 'a', 4, null, 2000)).toBe(false)
  })

  it('kvIncr：计数，过期后重新开始，保持原来的过期时间', async () => {
    await open()
    expect(await storage.kvIncr('cnt', 'a', 1, 100, 0)).toBe(1)
    expect(await storage.kvIncr('cnt', 'a', 2, 500, 10)).toBe(3)
    expect(await storage.kvGet('cnt', 'a', 99)).toBe(3)
    expect(await storage.kvGet('cnt', 'a', 100)).toBeUndefined()
    expect(await storage.kvIncr('cnt', 'a', 5, 300, 100)).toBe(5)
    expect(await storage.kvIncr('cnt', 'a', -1, null, 200)).toBe(4)
    expect(await storage.kvGet('cnt', 'a', 299)).toBe(4)
    expect(await storage.kvGet('cnt', 'a', 300)).toBeUndefined()
    // 大整数（比如 Telegram ID 级别）不丢精度
    expect(await storage.kvIncr('cnt', 'big', 2 ** 40, null, 0)).toBe(2 ** 40)
    expect(await storage.kvIncr('cnt', 'big', 1, null, 0)).toBe(2 ** 40 + 1)
  })

  it('jobsClaim：按时间取出到期任务，取出后就不在了', async () => {
    await open()
    const job = { botId: 'b', pluginId: 'p', name: 'n', payload: { a: 1 } }
    await storage.jobInsert({ ...job, id: '2', runAt: 200 })
    await storage.jobInsert({ ...job, id: '1', runAt: 100 })
    await storage.jobInsert({ ...job, id: '3', runAt: 300 })
    await storage.jobInsert({ ...job, id: '4', runAt: 1_767_225_600_000 })
    const first = await storage.jobsClaim(250, 1)
    expect(first.map((j) => j.id)).toEqual(['1'])
    expect(first[0]?.payload).toEqual({ a: 1 })
    expect(first[0]?.runAt).toBe(100)
    expect((await storage.jobsClaim(250, 10)).map((j) => j.id)).toEqual(['2'])
    expect(await storage.jobsClaim(250, 10)).toEqual([])
    await storage.jobDelete('3')
    const later = await storage.jobsClaim(2e12, 10)
    expect(later.map((j) => [j.id, j.runAt])).toEqual([['4', 1_767_225_600_000]])
  })

  it('并发领取任务时每个任务只给一个调用方', async () => {
    await open()
    for (let i = 0; i < 30; i++) {
      await storage.jobInsert({ id: `j${i}`, botId: 'b', pluginId: 'p', name: 'n', payload: null, runAt: i })
    }
    const batches = await Promise.all(Array.from({ length: 6 }, () => storage.jobsClaim(100, 7)))
    const ids = batches.flat().map((j) => j.id)
    expect(new Set(ids).size).toBe(ids.length)
    const rest = await storage.jobsClaim(100, 100)
    expect(ids.length + rest.length).toBe(30)
  })
})

describe('PostgresStorage 专有功能', () => {
  let storage: PostgresStorage
  afterEach(async () => {
    await storage.close()
  })

  it('publish / subscribe 和 exclusive', async () => {
    storage = await sharedPgliteStorage()
    await storage.init()
    const got: Array<string | null> = []
    await storage.subscribe('tgp_test', (m) => got.push(m))
    await storage.publish('tgp_test', 'hello')
    await expect.poll(() => got).toEqual(['hello'])

    const order: string[] = []
    const result = await storage.exclusive('x', async () => {
      order.push('in')
      return 42
    })
    expect(result).toBe(42)
    expect(order).toEqual(['in'])
  })

  it('插件可以用 Kysely 访问 PostgreSQL，bigint 读出来是 number', async () => {
    storage = await sharedPgliteStorage()
    await storage.init()
    const { Kysely } = await import('kysely')
    // biome-ignore lint/suspicious/noExplicitAny: 测试里的临时表
    const db = new Kysely<any>({ dialect: storage.getDialect() })
    await db.schema
      .createTable('t_users')
      .addColumn('id', 'bigint', (c) => c.primaryKey())
      .addColumn('name', 'text')
      .execute()
    await db.insertInto('t_users').values({ id: -1001234567890, name: 'a' }).execute()
    const rows = await db.selectFrom('t_users').selectAll().execute()
    expect(rows).toEqual([{ id: -1001234567890, name: 'a' }])
    const { count } = await db
      .selectFrom('t_users')
      .select((eb) => eb.fn.countAll().as('count'))
      .executeTakeFirstOrThrow()
    expect(count).toBe(1)
    await db.destroy()
  })

  it('没有连接信息时报错', () => {
    expect(() => new PostgresStorage({})).toThrow(/connectionString/)
  })
})
