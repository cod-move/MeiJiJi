import { type AiChatOptions, AiError, type AiMessage, type AiProvider, type AiReply } from '@meijiji/sdk'

export interface OpenAiCompatibleOptions {
  /** 接口地址，到 /v1 为止，例如 https://api.deepseek.com/v1、http://localhost:11434/v1 */
  baseUrl: string
  /** 本地模型（Ollama 等）可以不填 */
  apiKey?: string
  model: string
  /** 默认的回复 token 上限；不填则不传，由服务端决定 */
  maxTokens?: number
}

/**
 * OpenAI 兼容的 Chat Completions 接口：OpenAI、DeepSeek、通义千问、Kimi、智谱、Ollama、vLLM 等都支持。
 * 只用到最基本的字段，兼容性最好。
 */
export class OpenAiCompatibleProvider implements AiProvider {
  readonly name = 'openai'
  readonly model: string
  private readonly url: string

  constructor(private readonly options: OpenAiCompatibleOptions) {
    if (!options.model) throw new Error('OpenAI 兼容接口需要指定模型名（AI_MODEL）')
    this.model = options.model
    this.url = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`
  }

  async chat(messages: AiMessage[], { system, maxTokens, signal }: AiChatOptions): Promise<AiReply> {
    const body = {
      model: this.model,
      messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages],
      ...((maxTokens ?? this.options.maxTokens) ? { max_tokens: maxTokens ?? this.options.maxTokens } : {}),
    }
    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      signal,
    })
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 300)
      const kind =
        res.status === 429 ? 'rate_limited' : res.status === 401 || res.status === 403 ? 'auth' : 'failed'
      throw new AiError(kind, `AI 接口返回 ${res.status}：${detail}`)
    }

    const data = (await res.json()) as {
      model?: string
      choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }
    const choice = data.choices?.[0]
    if (choice?.finish_reason === 'content_filter') throw new AiError('refused', '模型拒绝回答')
    const content = choice?.message?.content
    if (typeof content !== 'string') throw new AiError('failed', 'AI 接口返回的格式不对')
    return {
      // 一些推理模型会把思考过程放在 <think> 标签里
      text: content.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, ''),
      model: data.model ?? this.model,
      inputTokens: data.usage?.prompt_tokens,
      outputTokens: data.usage?.completion_tokens,
    }
  }
}
