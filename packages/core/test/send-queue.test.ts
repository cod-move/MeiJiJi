import { describe, expect, it } from 'vitest'
import { SendQueue } from '../src'

describe('SendQueue', () => {
  it('同一聊天按顺序发送，不同聊天不互相阻塞', async () => {
    const queue = new SendQueue({ globalPerSecond: 100, groupPerMinute: 600, privatePerSecond: 20 })
    const order: string[] = []
    const send = (chat: number, label: string) =>
      queue.enqueue(chat, async () => {
        order.push(label)
        return label
      })

    const start = Date.now()
    const results = await Promise.all([send(-1, 'g1'), send(-1, 'g2'), send(5, 'p1'), send(5, 'p2')])
    const elapsed = Date.now() - start

    expect(results).toEqual(['g1', 'g2', 'p1', 'p2'])
    expect(order.indexOf('g1')).toBeLessThan(order.indexOf('g2'))
    expect(order.indexOf('p1')).toBeLessThan(order.indexOf('p2'))
    // 群：600/分钟 = 每 100ms 一条；私聊：每 50ms 一条
    expect(elapsed).toBeGreaterThanOrEqual(90)
    queue.stop()
  })

  it('调用失败时把错误交给调用方', async () => {
    const queue = new SendQueue()
    await expect(queue.enqueue(1, () => Promise.reject(new Error('fail')))).rejects.toThrow('fail')
    queue.stop()
  })
})
