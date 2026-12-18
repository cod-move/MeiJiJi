import { randomUUID } from 'node:crypto'
import type { JobContext, Scheduler } from '@meijiji/sdk'
import { Cron } from 'croner'
import type { Api } from 'grammy'
import type { Clock } from './kv.ts'
import type { CoreLogger } from './logger.ts'
import type { Storage } from './storage/types.ts'

const DAY_MS = 24 * 60 * 60_000
const BATCH_SIZE = 10
const MAX_BATCHES = 10

type JobHandler = (ctx: JobContext, payload: unknown) => unknown

interface CronEntry {
  /** 跨进程唯一的名字：Bot、插件和插件内的注册序号 */
  id: string
  cron: Cron
  /** 下次执行的时间（毫秒） */
  next: number | null
  running: boolean
  run: () => Promise<void>
}

/**
 * 两类任务：
 * - 延时任务（after/at）：写入存储，每隔 intervalMs 轮询一次到期任务。至多执行一次：先从存储里原子地
 *   取出再执行，出错只记日志不重试。多个进程共用数据库时，每个任务只会被一个进程取到。
 * - 周期任务（cron）：只存在内存中，每次启动时由插件重新注册。和延时任务一起在 tick() 里检查，
 *   使用平台时钟（测试时拨快假时钟就会触发）；错过多次时只补执行一次，上一次还没执行完时跳过。
 *   每次执行前在存储里抢一把锁（键包含计划执行时间），多个进程只有一个会执行。
 */
export class SchedulerService {
  private readonly handlers = new Map<string, { handler: JobHandler; ctx: JobContext }>()
  private readonly crons: CronEntry[] = []
  private timer?: NodeJS.Timeout
  private ticking = false
  private started = false
  private readonly cronCount = new Map<string, number>()

  constructor(
    private readonly storage: Storage,
    private readonly clock: Clock,
    private readonly logger: CoreLogger,
    private readonly intervalMs = 1000,
  ) {}

  forPlugin(botId: string, pluginId: string, api: Api): Scheduler {
    const key = (name: string) => `${botId}:${pluginId}:${name}`
    const jobCtx: JobContext = { botId, api }

    const add = async (runAt: number, name: string, payload: unknown) => {
      if (!this.handlers.has(key(name))) {
        this.logger.warn(`插件 ${pluginId} 添加了任务 ${name}，但还没有用 schedule.handle() 注册处理函数`)
      }
      const id = randomUUID()
      await this.storage.jobInsert({ id, botId, pluginId, name, payload: payload ?? null, runAt })
      return id
    }

    return {
      after: (delayMs, name, payload) => add(this.clock() + Math.max(0, delayMs), name, payload),
      at: (time, name, payload) => add(typeof time === 'number' ? time : time.getTime(), name, payload),
      cancel: (jobId) => this.storage.jobDelete(jobId),
      handle: (name, handler) => {
        this.handlers.set(key(name), { handler: handler as JobHandler, ctx: jobCtx })
      },
      cron: (pattern, handler, options) => {
        // 写错的表达式在这里就会抛错，插件 setup 失败
        const cron = new Cron(pattern, { paused: true, timezone: options?.timezone })
        const n = (this.cronCount.get(`${botId}:${pluginId}`) ?? 0) + 1
        this.cronCount.set(`${botId}:${pluginId}`, n)
        const entry: CronEntry = {
          id: `${botId}:${pluginId}:${n}`,
          cron,
          next: this.nextRun(cron),
          running: false,
          run: async () => {
            try {
              await handler(jobCtx)
            } catch (err) {
              this.logger.error(`插件 ${pluginId} 的周期任务 "${pattern}" 出错`, err)
            }
          },
        }
        this.crons.push(entry)
      },
    }
  }

  private nextRun(cron: Cron): number | null {
    return cron.nextRun(new Date(this.clock()))?.getTime() ?? null
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.timer = setInterval(() => void this.tick(), this.intervalMs)
    // 启动前错过的时间点不补执行
    for (const entry of this.crons) entry.next = this.nextRun(entry.cron)
  }

  stop(): void {
    this.started = false
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  /** 执行所有到期的延时任务和周期任务，返回执行的数量 */
  async tick(): Promise<number> {
    const crons = this.tickCrons()
    const jobs = await this.tickJobs()
    return (await crons) + jobs
  }

  private async tickCrons(): Promise<number> {
    const now = this.clock()
    const due = this.crons.filter((e) => e.next !== null && e.next <= now && !e.running)
    const runs = due.map(async (entry) => {
      const scheduled = entry.next as number
      entry.next = this.nextRun(entry.cron)
      entry.running = true
      try {
        // 同一个计划时间点只有抢到锁的进程执行；锁保留一天，足够覆盖各进程的时钟误差
        const won = await this.storage.kvSetIfAbsent('cron', `${entry.id}:${scheduled}`, 1, now + DAY_MS, now)
        if (!won) return 0
        await entry.run()
        return 1
      } catch (err) {
        this.logger.error(`周期任务 ${entry.id} 加锁失败`, err)
        return 0
      } finally {
        entry.running = false
      }
    })
    return (await Promise.all(runs)).reduce<number>((a, b) => a + b, 0)
  }

  private async tickJobs(): Promise<number> {
    if (this.ticking) return 0
    this.ticking = true
    let done = 0
    try {
      // 小批量领取：领到的任务即使进程退出也不会再执行，批量太大时多进程之间也分配不均
      for (let batch = 0; batch < MAX_BATCHES; batch++) {
        const jobs = await this.storage.jobsClaim(this.clock(), BATCH_SIZE)
        for (const job of jobs) {
          const reg = this.handlers.get(`${job.botId}:${job.pluginId}:${job.name}`)
          if (!reg) {
            this.logger.warn(`丢弃任务 ${job.pluginId}/${job.name}：没有对应的处理函数（插件可能已移除）`)
            continue
          }
          try {
            await reg.handler(reg.ctx, job.payload)
            done++
          } catch (err) {
            this.logger.error(`插件 ${job.pluginId} 的任务 ${job.name} 出错`, err)
          }
        }
        if (jobs.length < BATCH_SIZE) break
      }
    } catch (err) {
      this.logger.error('读取到期任务失败', err)
    } finally {
      this.ticking = false
    }
    return done
  }
}
