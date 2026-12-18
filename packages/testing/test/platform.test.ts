import { createPlatform } from '@meijiji/core'
import { definePlugin, z } from '@meijiji/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestBot, type TestBot } from '../src'

const echo = definePlugin({
  id: 'echo',
  version: '1.0.0',
  description: '复读',
  config: z.object({
    prefix: z.string().default('echo: ').describe('前缀'),
    times: z.number().int().min(1).max(3).default(1).describe('重复次数'),
  }),
  setup({ composer, config }) {
    composer.on('message:text', async (ctx) => {
      const cfg = await config.get(ctx)
      await ctx.reply(cfg.prefix + ctx.message.text.repeat(cfg.times))
    })
  },
})

let current: TestBot | undefined
afterEach(async () => {
  await current?.dispose()
  current = undefined
})
const setup = async (...args: Parameters<typeof createTestBot>) => {
  current = await createTestBot(...args)
  return current
}

describe('插件网关', () => {
  it('管理员可以在群里停用和启用插件', async () => {
    const t = await setup({ plugins: [echo] })
    const group = t.group()
    const admin = t.user()
    t.setMember(group.id, admin.id, 'administrator')

    await t.message(group, admin, 'hi')
    expect(t.lastText()).toBe('echo: hi')

    await t.message(group, admin, '/disable echo')
    expect(t.lastText()).toContain('已停用插件 echo')
    t.clearCalls()
    await t.message(group, admin, 'hi')
    expect(t.sentTexts()).toEqual([])

    await t.message(group, admin, '/enable echo')
    await t.message(group, admin, 'hi')
    expect(t.lastText()).toBe('echo: hi')
  })

  it('停用只影响当前群', async () => {
    const t = await setup({ plugins: [echo] })
    const [g1, g2] = [t.group(), t.group()]
    const admin = t.user()
    t.setMember(g1.id, admin.id, 'creator')
    await t.message(g1, admin, '/disable echo')
    t.clearCalls()
    await t.message(g2, admin, 'hi')
    expect(t.lastText()).toBe('echo: hi')
  })

  it('普通成员不能停用插件', async () => {
    const t = await setup({ plugins: [echo] })
    const group = t.group()
    await t.message(group, t.user(), '/disable echo')
    expect(t.lastText()).toContain('需要管理员权限')
  })

  it('平台超管在任何群都有权限', async () => {
    const t = await setup({ plugins: [echo], superusers: [42] })
    await t.message(t.group(), t.user({ id: 42 }), '/disable echo')
    expect(t.lastText()).toContain('已停用插件 echo')
  })

  it('按优先级处理，出错的插件不影响后续插件', async () => {
    const order: string[] = []
    const broken = definePlugin({
      id: 'broken',
      version: '1.0.0',
      priority: 10,
      setup({ composer }) {
        composer.on('message', () => {
          order.push('broken')
          throw new Error('boom')
        })
      },
    })
    const after = definePlugin({
      id: 'after',
      version: '1.0.0',
      setup({ composer }) {
        composer.on('message', () => {
          order.push('after')
        })
      },
    })
    const t = await setup({ plugins: [after, broken] })
    await t.message(t.group(), t.user(), 'x')
    expect(order).toEqual(['broken', 'after'])
  })

  it('/help 只列出当前聊天可用且有权限的命令', async () => {
    const withCmd = definePlugin({
      id: 'tools',
      version: '1.0.0',
      setup({ command }) {
        command('ping', { description: '测试连通' }, (ctx) => ctx.reply('pong'))
        command('secret', { description: '管理员命令', role: 'admin' }, (ctx) => ctx.reply('ok'))
      },
    })
    const t = await setup({ plugins: [withCmd] })
    const group = t.group()
    await t.message(group, t.user(), '/help')
    const help = t.lastText() ?? ''
    expect(help).toContain('/ping — 测试连通')
    expect(help).not.toContain('/secret')

    await t.message(group, t.user(), '/ping@test_bot')
    expect(t.lastText()).toBe('pong')
  })
})

describe('配置', () => {
  it('/set 按 Schema 校验并按聊天保存', async () => {
    const t = await setup({ plugins: [echo] })
    const [g1, g2] = [t.group(), t.group()]
    const admin = t.user()
    t.setMember(g1.id, admin.id, 'administrator')

    await t.message(g1, admin, '/set echo times 2')
    expect(t.lastText()).toContain('已保存 times = 2')
    await t.message(g1, admin, '/set echo times 9')
    expect(t.lastText()).toContain('配置无效')
    await t.message(g1, admin, '/set echo prefix >> ')
    await t.message(g1, admin, '/set echo nope 1')
    expect(t.lastText()).toContain('没有配置项 nope')

    await t.message(g1, admin, 'ab')
    expect(t.lastText()).toBe('>>abab')
    await t.message(g2, admin, 'ab')
    expect(t.lastText()).toBe('echo: ab')

    await t.message(g1, admin, '/config echo')
    expect(t.lastText()).toContain('times = 2')
    expect(t.lastText()).toContain('重复次数')
  })

  it('全局配置被聊天配置覆盖', async () => {
    const t = await setup({ plugins: [echo], superusers: [1] })
    const su = t.user({ id: 1 })
    const [g1, g2] = [t.group(), t.group()]
    await t.message(g1, su, '/setglobal echo prefix G:')
    await t.message(g2, su, '/set echo prefix C:')
    await t.message(g1, su, 'x')
    expect(t.lastText()).toBe('G:x')
    await t.message(g2, su, 'x')
    expect(t.lastText()).toBe('C:x')
  })

  it('缺少默认值的配置在启动时报错', () => {
    const bad = definePlugin({
      id: 'bad',
      version: '1.0.0',
      config: z.object({ token: z.string() }),
      setup() {},
    })
    expect(() => createPlatform({ bots: [{ token: '1:x' }], plugins: [bad] })).toThrow(/缺少默认值/)
  })
})

describe('插件服务', () => {
  it('kv 按插件隔离并支持过期时间', async () => {
    let api: { set: () => Promise<void>; get: () => Promise<unknown> } | undefined
    const p = definePlugin({
      id: 'store',
      version: '1.0.0',
      setup({ kv }) {
        api = {
          set: () => kv.chat(1).set('k', { v: 1 }, { ttl: 1000 }),
          get: () => kv.chat(1).get('k'),
        }
      },
    })
    const t = await setup({ plugins: [p] })
    await api?.set()
    expect(await api?.get()).toEqual({ v: 1 })
    await t.advance(1000)
    expect(await api?.get()).toBeUndefined()
  })

  it('事件总线在插件之间传递消息', async () => {
    const received: unknown[] = []
    const a = definePlugin({
      id: 'emitter',
      version: '1.0.0',
      setup({ composer, events }) {
        composer.on('message', async (ctx, next) => {
          await events.emit('demo.seen', { user: ctx.from?.id })
          await next()
        })
      },
    })
    const b = definePlugin({
      id: 'listener',
      version: '1.0.0',
      setup({ events }) {
        events.on('demo.seen', (payload) => {
          received.push(payload)
        })
      },
    })
    const t = await setup({ plugins: [a, b] })
    await t.message(t.group(), t.user({ id: 7 }), 'hi')
    expect(received).toEqual([{ user: 7 }])
  })
})
