import { createServer, type Server } from 'node:http'
import { AiError } from '@meijiji/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AnthropicProvider,
  createAiProvider,
  createAiService,
  createLogger,
  OpenAiCompatibleProvider,
} from '../src'

interface Captured {
  url: string
  headers: Record<string, string | string[] | undefined>
  body: Record<string, unknown>
}

let server: Server | undefined
afterEach(() => {
  server?.close()
  server = undefined
})

/** 启动一个本地假接口：记录请求，返回 reply(请求) 给出的状态码和内容 */
const fakeApi = async (reply: (req: Captured) => { status?: number; body: unknown }) => {
  const captured: Captured[] = []
  server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const c = { url: req.url ?? '', headers: req.headers, body: raw ? JSON.parse(raw) : {} }
    captured.push(c)
    const { status = 200, body } = reply(c)
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  })
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return { baseUrl: `http://127.0.0.1:${port}`, captured }
}

const claudeMessage = (text: string, extra: Record<string, unknown> = {}) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  content: [{ type: 'text', text }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 3, output_tokens: 5 },
  ...extra,
})

describe('OpenAI 兼容接口', () => {
  it('发送系统提示词和对话，去掉 <think>', async () => {
    const api = await fakeApi(() => ({
      body: {
        model: 'deepseek-chat',
        choices: [{ message: { content: '<think>想一想</think>\n你好！' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 7, completion_tokens: 2 },
      },
    }))
    const ai = new OpenAiCompatibleProvider({
      baseUrl: `${api.baseUrl}/v1/`,
      apiKey: 'sk-test',
      model: 'deepseek-chat',
    })
    const reply = await ai.chat([{ role: 'user', content: '嗨' }], { system: '简洁' })
    expect(reply).toEqual({ text: '你好！', model: 'deepseek-chat', inputTokens: 7, outputTokens: 2 })
    expect(api.captured[0]?.url).toBe('/v1/chat/completions')
    expect(api.captured[0]?.headers.authorization).toBe('Bearer sk-test')
    expect(api.captured[0]?.body).toEqual({
      model: 'deepseek-chat',
      messages: [
        { role: 'system', content: '简洁' },
        { role: 'user', content: '嗨' },
      ],
    })
  })

  it('把 HTTP 错误归类', async () => {
    let status = 429
    const api = await fakeApi(() => ({ status, body: { error: 'nope' } }))
    const ai = new OpenAiCompatibleProvider({ baseUrl: api.baseUrl, model: 'm' })
    await expect(ai.chat([{ role: 'user', content: 'x' }], {})).rejects.toMatchObject({
      kind: 'rate_limited',
    })
    status = 401
    await expect(ai.chat([{ role: 'user', content: 'x' }], {})).rejects.toMatchObject({ kind: 'auth' })
    status = 500
    await expect(ai.chat([{ role: 'user', content: 'x' }], {})).rejects.toMatchObject({ kind: 'failed' })
  })
})

describe('Claude 原生接口', () => {
  it('默认 claude-opus-5-5，开启服务端 fallbacks，可设置 effort', async () => {
    const api = await fakeApi(() => ({ body: claudeMessage('你好') }))
    const ai = new AnthropicProvider({ apiKey: 'sk-ant-test', baseUrl: api.baseUrl, effort: 'low' })
    const reply = await ai.chat([{ role: 'user', content: '嗨' }], { system: '简洁' })
    expect(reply).toEqual({ text: '你好', model: 'claude-opus-5-5', inputTokens: 3, outputTokens: 5 })

    const req = api.captured[0]
    expect(req?.url).toMatch(/^\/v1\/messages/)
    expect(String(req?.headers['anthropic-beta'])).toContain('server-side-fallback-2026-07-01')
    expect(req?.body).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      system: '简洁',
      messages: [{ role: 'user', content: '嗨' }],
      output_config: { effort: 'low' },
      fallbacks: 'default',
    })
    expect(req?.body).not.toHaveProperty('thinking')
  })

  it('不支持 fallbacks 的模型或手动关闭时不发送', async () => {
    const api = await fakeApi(() => ({ body: claudeMessage('ok') }))
    await new AnthropicProvider({ apiKey: 'k', baseUrl: api.baseUrl, model: 'claude-haiku-5-5' }).chat(
      [{ role: 'user', content: 'x' }],
      {},
    )
    await new AnthropicProvider({ apiKey: 'k', baseUrl: api.baseUrl, fallbacks: false }).chat(
      [{ role: 'user', content: 'x' }],
      {},
    )
    for (const req of api.captured) {
      expect(req.body).not.toHaveProperty('fallbacks')
      expect(req.headers['anthropic-beta']).toBeUndefined()
    }
  })

  it('拒答和密钥错误', async () => {
    let mode: 'refusal' | 'auth' = 'refusal'
    const api = await fakeApi(() =>
      mode === 'refusal'
        ? { body: claudeMessage('', { content: [], stop_reason: 'refusal' }) }
        : {
            status: 401,
            body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } },
          },
    )
    const ai = new AnthropicProvider({ apiKey: 'k', baseUrl: api.baseUrl })
    await expect(ai.chat([{ role: 'user', content: 'x' }], {})).rejects.toMatchObject({ kind: 'refused' })
    mode = 'auth'
    await expect(ai.chat([{ role: 'user', content: 'x' }], {})).rejects.toMatchObject({ kind: 'auth' })
  })
})

describe('AI 服务', () => {
  const logger = createLogger({ level: 'silent' })
  it('没有配置时不可用', async () => {
    const service = createAiService(undefined, logger)
    expect(service.available).toBe(false)
    await expect(service.chat([{ role: 'user', content: 'x' }])).rejects.toBeInstanceOf(AiError)
  })

  it('对话必须以 user 开头；普通异常包装成 AiError', async () => {
    const service = createAiService(
      {
        name: 'broken',
        model: 'm',
        chat: async () => {
          throw new Error('boom')
        },
      },
      logger,
    )
    await expect(service.chat([{ role: 'assistant', content: 'x' }])).rejects.toMatchObject({
      kind: 'failed',
    })
    await expect(service.chat([{ role: 'user', content: 'x' }])).rejects.toMatchObject({
      kind: 'failed',
      message: 'boom',
    })
  })

  it('createAiProvider 检查配置', () => {
    expect(() => createAiProvider({ provider: 'openai', model: 'x' })).toThrow('AI_BASE_URL')
    expect(() => createAiProvider({ provider: 'openai', baseUrl: 'http://x' })).toThrow('AI_MODEL')
    expect(createAiProvider({ provider: 'anthropic', apiKey: 'k' }).model).toBe('claude-opus-5-5')
  })
})
