import { randomUUID } from 'node:crypto'
import type { JobContext, Scheduler } from '@tgp/sdk'
import { Cron } from 'croner'
import type { Api } from 'grammy'
import type { Clock } from './kv'
import type { CoreLogger } from './logger'
import type { Storage } from './storage/types'

type JobHandler = (ctx: JobContext, payload: unknown) => unknown

interface CronEntry {
  pattern: string
  timezone?: string
  run: () => Promise<void>
  job?: Cron
}

/**
 * 两类任务：
 * - 延时任务（after/at）：写入存储，每隔 intervalMs 轮询一次到期任务。至多执行一次：先删除再执行，
 *   出错只记日志不重试。
 * - 周期任务（cron）：只存在内存中，由 croner 驱动，每次启动时由插件重新注册。
 */
export class SchedulerService {
  private readonly handlers = new Map<string, { handler: JobHandler; ctx: JobContext }>()
  private readonly crons: CronEntry[] = []
  private timer?: NodeJS.Timeout
  private ticking = false
  private started = false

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
        // 立即校验表达式，写错了在启动时就报错
        new Cron(pattern, { paused: true, timezone: options?.timezone }).stop()
        const entry: CronEntry = {
          pattern,
          timezone: options?.timezone,
          run: async () => {
            try {
              await handler(jobCtx)
            } catch (err) {
              this.logger.error(`插件 ${pluginId} 的周期任务 "${pattern}" 出错`, err)
            }
          },
        }
        this.crons.push(entry)
        if (this.started) this.startCron(entry)
      },
    }
  }

  private startCron(entry: CronEntry) {
    entry.job = new Cron(entry.pattern, { timezone: entry.timezone, protect: true }, entry.run)
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.timer = setInterval(() => void this.tick(), this.intervalMs)
    for (const entry of this.crons) this.startCron(entry)
  }

  stop(): void {
    this.started = false
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    for (const entry of this.crons) entry.job?.stop()
  }

  /** 执行所有到期的延时任务，返回成功执行的数量 */
  async tick(): Promise<number> {
    if (this.ticking) return 0
    this.ticking = true
    let done = 0
    try {
      const jobs = await this.storage.jobsDue(this.clock(), 100)
      for (const job of jobs) {
        await this.storage.jobDelete(job.id)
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
    } catch (err) {
      this.logger.error('读取到期任务失败', err)
    } finally {
      this.ticking = false
    }
    return done
  }
}
