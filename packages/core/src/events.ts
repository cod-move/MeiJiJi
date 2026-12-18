import type { EventBus } from '@meijiji/sdk'
import type { CoreLogger } from './logger.ts'

type Handler = (payload: unknown) => unknown

export class EventBusImpl implements EventBus {
  private readonly handlers = new Map<string, Set<Handler>>()

  constructor(private readonly logger: CoreLogger) {}

  on<P = unknown>(event: string, handler: (payload: P) => unknown): () => void {
    let set = this.handlers.get(event)
    if (!set) {
      set = new Set()
      this.handlers.set(event, set)
    }
    set.add(handler as Handler)
    return () => set.delete(handler as Handler)
  }

  async emit(event: string, payload?: unknown): Promise<void> {
    const set = this.handlers.get(event)
    if (!set || set.size === 0) return
    const results = await Promise.allSettled([...set].map(async (h) => h(payload)))
    for (const r of results) {
      if (r.status === 'rejected') this.logger.error(`事件 ${event} 的监听者出错`, r.reason)
    }
  }
}
