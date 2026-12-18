import { randomUUID } from 'node:crypto'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { definePlugin } from '@meijiji/sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
// core 不能依赖 @meijiji/testing（会循环依赖），直接引用源码
import { createPglite } from '../../testing/src/pglite'
import { createLogger, createPlatform, PostgresStorage } from '../src'

/**
 * 用真正的 node-postgres 驱动经 TCP 连接数据库：覆盖 createPgPool（连接池、int8 解析、advisory lock、
 * LISTEN/NOTIFY）和多个平台实例共用一个数据库的情况。
 *
 * 默认连接 PGlite 的协议服务器，不需要安装 PostgreSQL。设置 MEIJIJI_TEST_PG_URL 时连接真正的 PostgreSQL（CI 里这样跑）；
 * PGlite 底层只有一个会话，advisory lock 和 NOTIFY 的跨连接行为只有在真正的 PostgreSQL 上才能验证。
 */
const realUrl = process.env.MEIJIJI_TEST_PG_URL
let db: Awaited<ReturnType<typeof createPglite>> | undefined
let server: PGLiteSocketServer | undefined
let url: string
/** 每次运行用不同的键，真实数据库里留着上次的数据也不影响 */
const run = randomUUID().slice(0, 8)

beforeAll(async () => {
  if (realUrl) {
    url = realUrl
    return
  }
  db = await createPglite()
  server = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1', maxConnections: 20 })
  await server.start()
  url = `postgres://postgres@${server.getServerConn()}/postgres?sslmode=disable`
}, 120_000)

afterAll(async () => {
  await server?.stop()
  await db?.close()
})

describe('PostgresStorage + node-postgres', () => {
  it('并发初始化、读写、计数、领取任务', async () => {
    const storage = new PostgresStorage({ connectionString: url, max: 4 })
    const other = new PostgresStorage({ connectionString: url, max: 4 })
    // 两个进程同时启动，CREATE TABLE IF NOT EXISTS 在 advisory lock 里执行，不会冲突
    await Promise.all([storage.init(), other.init()])

    await storage.kvSet(run, 'a', { id: -1001234567890 }, null)
    expect(await other.kvGet(run, 'a', 0)).toEqual({ id: -1001234567890 })
    const counts = await Promise.all(
      Array.from({ length: 10 }, (_, i) => (i % 2 ? storage : other).kvIncr(run, 'n', 1, null, 0)),
    )
    expect([...counts].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])

    // 用过去的时间，保证只领到这次插入的任务之前的旧任务也会被领走，所以只检查这次的 ID
    for (let i = 0; i < 20; i++) {
      await storage.jobInsert({
        id: `${run}-${i}`,
        botId: 'b',
        pluginId: 'p',
        name: 'n',
        payload: i,
        runAt: 1_767_225_600_000 + i,
      })
    }
    const claimed = await Promise.all([
      storage.jobsClaim(2e12, 50),
      other.jobsClaim(2e12, 50),
      storage.jobsClaim(2e12, 50),
    ])
    const ids = claimed
      .flat()
      .map((j) => j.id)
      .filter((id) => id.startsWith(run))
    expect(ids).toHaveLength(20)
    expect(new Set(ids).size).toBe(20)
    expect(claimed.flat().every((j) => typeof j.runAt === 'number')).toBe(true)

    const result = await storage.exclusive('test', async () => 42)
    expect(result).toBe(42)

    await storage.close()
    await other.close()
  })

  it.runIf(realUrl)('exclusive 跨连接互斥，NOTIFY 能送达其他进程', async () => {
    const a = new PostgresStorage({ connectionString: url, max: 4 })
    const b = new PostgresStorage({ connectionString: url, max: 4 })
    await Promise.all([a.init(), b.init()])

    const order: string[] = []
    const section = (name: string) => async () => {
      order.push(`${name}1`)
      await new Promise((r) => setTimeout(r, 100))
      order.push(`${name}2`)
    }
    await Promise.all([a.exclusive(run, section('a')), b.exclusive(run, section('b'))])
    expect(order.join(',')).toMatch(/^(a1,a2,b1,b2|b1,b2,a1,a2)$/)

    const got: Array<string | null> = []
    await b.subscribe('tgp_test', (m) => got.push(m))
    await a.publish('tgp_test', run)
    await expect.poll(() => got).toContain(run)

    await a.close()
    await b.close()
  })

  it('两个平台实例共用数据库：延时任务和周期任务都只执行一次', async () => {
    // 每次运行用不同的起始时间，真实数据库里上次留下的周期任务锁不会挡住这次
    let now = Date.UTC(2030, 0, 1) + Number.parseInt(run.slice(0, 4), 16) * 60_000
    const ran: string[] = []
    const plugin = definePlugin({
      id: 'multi',
      version: '1.0.0',
      setup({ schedule }) {
        schedule.handle<string>('job', (_ctx, payload) => {
          ran.push(`job:${payload}`)
        })
        schedule.cron('* * * * *', () => {
          ran.push('cron')
        })
      },
      async onStart({ schedule }) {
        await schedule.at(now + 30_000, 'job', run)
      },
    })
    const make = () =>
      createPlatform({
        bots: [
          { token: '1:TEST', botInfo: { id: 1, is_bot: true, first_name: 'T', username: 't_bot' } as never },
        ],
        plugins: [plugin],
        storage: new PostgresStorage({ connectionString: url, max: 4 }),
        clock: () => now,
        logger: createLogger({ level: 'silent' }),
      })
    const p1 = make()
    const p2 = make()
    await Promise.all([p1.init(), p2.init()])
    // 两个实例的 onStart 各安排了一个任务：每个任务只执行一次，所以一共两次
    for (const p of [p1, p2]) for (const bot of p.bots) await bot.runStartHooks()

    now += 61_000
    await Promise.all([p1.runDueJobs(), p2.runDueJobs()])
    expect(ran.filter((r) => r === 'cron')).toHaveLength(1)
    expect(ran.filter((r) => r === `job:${run}`)).toHaveLength(2)

    now += 60_000
    await Promise.all([p1.runDueJobs(), p2.runDueJobs(), p1.runDueJobs()])
    expect(ran.filter((r) => r === 'cron')).toHaveLength(2)
    await p1.stop()
    await p2.stop()
  })
})
