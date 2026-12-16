export interface SendLimits {
  /** 全局每秒最多发送条数（Telegram 约 30） */
  globalPerSecond: number
  /** 同一个群或频道每分钟最多条数（Telegram 约 20） */
  groupPerMinute: number
  /** 同一个私聊每秒最多条数（Telegram 约 1） */
  privatePerSecond: number
}

export const DEFAULT_SEND_LIMITS: SendLimits = {
  globalPerSecond: 25,
  groupPerMinute: 20,
  privatePerSecond: 1,
}

interface Task {
  chatKey: string
  interval: number
  run: () => void
}

/**
 * 主动发送消息的限流队列。按聊天维护最早可发送时间，再加一个全局每秒上限。
 * 同一个聊天内保持先进先出；不同聊天之间互不阻塞。
 * 遇到 429 时由 auto-retry 按 retry_after 等待重试。
 */
export class SendQueue {
  private readonly tasks: Task[] = []
  private readonly nextAllowed = new Map<string, number>()
  private readonly recent: number[] = []
  private timer?: NodeJS.Timeout
  private stopped = false

  constructor(private readonly limits: SendLimits = DEFAULT_SEND_LIMITS) {}

  enqueue<T>(chatId: number | string, call: () => Promise<T>): Promise<T> {
    if (this.stopped) return Promise.reject(new Error('发送队列已停止'))
    const chatKey = String(chatId)
    const isPrivate = typeof chatId === 'number' && chatId > 0
    const interval = isPrivate ? 1000 / this.limits.privatePerSecond : 60_000 / this.limits.groupPerMinute
    return new Promise<T>((resolve, reject) => {
      this.tasks.push({ chatKey, interval, run: () => void call().then(resolve, reject) })
      this.pump()
    })
  }

  get size(): number {
    return this.tasks.length
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }

  private pump(): void {
    if (this.timer || this.stopped) return
    for (;;) {
      if (this.tasks.length === 0) return
      const now = Date.now()
      while (this.recent.length > 0 && (this.recent[0] ?? 0) <= now - 1000) this.recent.shift()
      if (this.recent.length >= this.limits.globalPerSecond) {
        this.wait((this.recent[0] ?? now) + 1000 - now)
        return
      }

      // 找第一个所在聊天已经可以发送的任务；同一聊天只看排在最前面的那个
      const seen = new Set<string>()
      let index = -1
      let earliest = Number.POSITIVE_INFINITY
      for (let i = 0; i < this.tasks.length; i++) {
        const task = this.tasks[i] as Task
        if (seen.has(task.chatKey)) continue
        seen.add(task.chatKey)
        const allowedAt = this.nextAllowed.get(task.chatKey) ?? 0
        if (allowedAt <= now) {
          index = i
          break
        }
        earliest = Math.min(earliest, allowedAt)
      }
      if (index === -1) {
        this.wait(earliest - now)
        return
      }

      const [task] = this.tasks.splice(index, 1) as [Task]
      this.recent.push(now)
      this.nextAllowed.set(task.chatKey, now + task.interval)
      task.run()
      this.cleanup(now)
    }
  }

  private wait(ms: number): void {
    this.timer = setTimeout(
      () => {
        this.timer = undefined
        this.pump()
      },
      Math.max(1, Math.ceil(ms)),
    )
  }

  /** 防止 nextAllowed 无限增长 */
  private cleanup(now: number): void {
    if (this.nextAllowed.size < 1000) return
    for (const [key, at] of this.nextAllowed) if (at <= now) this.nextAllowed.delete(key)
  }
}
