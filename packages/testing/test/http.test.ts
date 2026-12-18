import { createLogger, createPlatform } from '@meijiji/core'
import { definePlugin, isPublicAddress, type PluginHttp } from '@meijiji/sdk'
import type { Transformer } from 'grammy'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestBot, TEST_BOT_INFO, type TestBot } from '../src'

let t: TestBot | undefined
afterEach(async () => {
  await t?.dispose()
  t = undefined
})

describe('插件 HTTP 路由', () => {
  it('注册路由、读取参数、生成公网地址，以及 404 / 405 / healthz', async () => {
    let http: PluginHttp | undefined
    const plugin = definePlugin({
      id: 'echo',
      version: '1.0.0',
      setup(ctx) {
        http = ctx.http
        ctx.http.post('/say/:word', async (req, params) =>
          Response.json({ word: params.word, body: await req.json() }),
        )
      },
    })
    t = await createTestBot({ plugins: [plugin] })
    expect(http?.url('/say/hi')).toBe('https://bot.example.com/b/1000/echo/say/hi')

    const res = await t.request('POST', '/b/1000/echo/say/%E4%BD%A0%E5%A5%BD', { body: { a: 1 } })
    expect(await res.json()).toEqual({ word: '你好', body: { a: 1 } })
    expect((await t.request('GET', '/b/1000/echo/say/hi')).status).toBe(405)
    expect((await t.request('POST', '/b/1000/echo/nope')).status).toBe(404)
    expect(await (await t.request('GET', '/healthz')).text()).toBe('ok')
  })

  it('处理函数出错时返回 500，路由冲突时启动失败', async () => {
    const broken = definePlugin({
      id: 'broken',
      version: '1.0.0',
      setup({ http }) {
        http.get('/x', () => {
          throw new Error('boom')
        })
      },
    })
    t = await createTestBot({ plugins: [broken] })
    expect((await t.request('GET', '/b/1000/broken/x')).status).toBe(500)

    const twice = definePlugin({
      id: 'twice',
      version: '1.0.0',
      setup({ http }) {
        http.get('/a/:id', () => new Response())
        http.get('/a/list', () => new Response())
      },
    })
    await expect(createTestBot({ plugins: [twice] })).rejects.toThrow('路由冲突')
  })
})

describe('周期任务', () => {
  it('按平台时钟触发，错过多次只补一次', async () => {
    const runs: number[] = []
    const plugin = definePlugin({
      id: 'ticker',
      version: '1.0.0',
      setup({ schedule, now }) {
        schedule.cron('*/5 * * * *', () => {
          runs.push(now())
        })
      },
    })
    t = await createTestBot({ plugins: [plugin] })
    await t.advance(4 * 60_000)
    expect(runs).toHaveLength(0)
    await t.advance(60_000)
    expect(runs).toHaveLength(1)
    await t.advance(60 * 60_000)
    expect(runs).toHaveLength(2)
    await expect(
      createTestBot({
        plugins: [
          definePlugin({ id: 'bad-cron', version: '1', setup: (c) => c.schedule.cron('nope', () => {}) }),
        ],
      }),
    ).rejects.toThrow('bad-cron')
  })
})

describe('isPublicAddress', () => {
  it('拒绝内网、回环、链路本地地址', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '::1',
      'fd00::1',
      '::ffff:10.0.0.1',
      '0.0.0.0',
      'nope',
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false)
    }
    for (const ip of ['1.1.1.1', '149.154.167.220', '2001:4860:4860::8888']) {
      expect(isPublicAddress(ip), ip).toBe(true)
    }
  })
})

describe('Webhook 模式', () => {
  it('启动时设置 Webhook，只接受带正确密钥的推送', async () => {
    const calls: Array<{ method: string; payload: Record<string, unknown> }> = []
    const transformer: Transformer = async (_prev, method, payload) => {
      calls.push({ method, payload: payload as Record<string, unknown> })
      return {
        ok: true,
        result:
          method === 'sendMessage' ? { message_id: 1, date: 0, chat: { id: 5, type: 'private' } } : true,
      } as never
    }
    const ping = definePlugin({
      id: 'ping',
      version: '1.0.0',
      setup: ({ command }) => command('ping', (ctx) => ctx.reply('pong')),
    })
    const platform = createPlatform({
      bots: [{ token: `${TEST_BOT_INFO.id}:TEST`, botInfo: TEST_BOT_INFO }],
      plugins: [ping],
      logger: createLogger({ level: 'silent' }),
      apiTransformers: [transformer],
      http: { port: 0, host: '127.0.0.1' },
      publicUrl: 'https://bot.example.com/',
      webhook: true,
    })
    try {
      await platform.start()
      const setWebhook = calls.find((c) => c.method === 'setWebhook')?.payload
      expect(setWebhook?.url).toBe('https://bot.example.com/tg/1000')
      const secret = String(setWebhook?.secret_token)
      expect(secret).toMatch(/^[0-9a-f]{64}$/)

      const update = {
        update_id: 1,
        message: {
          message_id: 1,
          date: 0,
          chat: { id: 5, type: 'private', first_name: 'A' },
          from: { id: 5, is_bot: false, first_name: 'A' },
          text: '/ping',
          entities: [{ type: 'bot_command', offset: 0, length: 5 }],
        },
      }
      const post = (headers: Record<string, string>) =>
        fetch(`http://127.0.0.1:${platform.httpPort}/tg/1000`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify(update),
        })
      expect((await post({ 'x-telegram-bot-api-secret-token': 'wrong' })).status).toBe(401)
      expect(calls.some((c) => c.method === 'sendMessage')).toBe(false)
      expect((await post({ 'x-telegram-bot-api-secret-token': secret })).status).toBe(200)
      expect(calls.find((c) => c.method === 'sendMessage')?.payload.text).toBe('pong')
    } finally {
      await platform.stop()
    }
  })

  it('配置不完整时拒绝启动', () => {
    const base = { bots: [{ token: '1:x' }], plugins: [] }
    expect(() => createPlatform({ ...base, webhook: true, http: { port: 0 } })).toThrow('https')
    expect(() => createPlatform({ ...base, webhook: true, publicUrl: 'https://a.b' })).toThrow('http.port')
  })
})
