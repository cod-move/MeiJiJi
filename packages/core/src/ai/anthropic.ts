import Anthropic from '@anthropic-ai/sdk'
import { type AiChatOptions, AiError, type AiMessage, type AiProvider, type AiReply } from '@meijiji/sdk'

export type ClaudeEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface AnthropicOptions {
  /** 不填时由 SDK 读取环境变量 ANTHROPIC_API_KEY（或 ant auth login 的登录信息） */
  apiKey?: string
  /** 一般不用填；走代理或兼容网关时设置 */
  baseUrl?: string
  /** 默认 claude-opus-5-5 */
  model?: string
  /** 思考深度；不填用模型默认值。闲聊场景用 low 通常就够了，也更快、更便宜 */
  effort?: ClaudeEffort
  /**
   * 模型因内容安全拒答时，由服务端自动换一个模型重新回答（server-side fallbacks）。
   * 默认开启，只对支持的模型生效；走第三方网关时如果报错可以关掉。
   */
  fallbacks?: boolean
  maxTokens?: number
}

export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5'

/** 支持服务端 fallbacks 的模型 */
const FALLBACK_MODELS = /^claude-(fable-5-[12]|opus-5(-5)?|sonnet-5-5)$/

/** Claude 原生接口（官方 SDK） */
export class AnthropicProvider implements AiProvider {
  readonly name = 'anthropic'
  readonly model: string
  private readonly client: Anthropic

  constructor(private readonly options: AnthropicOptions = {}) {
    this.model = options.model || DEFAULT_CLAUDE_MODEL
    this.client = new Anthropic({ apiKey: options.apiKey, baseURL: options.baseUrl })
  }

  async chat(messages: AiMessage[], { system, maxTokens, signal }: AiChatOptions): Promise<AiReply> {
    const useFallbacks = (this.options.fallbacks ?? true) && FALLBACK_MODELS.test(this.model)
    const params: Anthropic.Beta.MessageCreateParamsNonStreaming = {
      model: this.model,
      // 新模型的思考默认开启，思考也占用这个额度，所以给足
      max_tokens: maxTokens ?? this.options.maxTokens ?? 16000,
      messages: messages.map((m): Anthropic.Beta.BetaMessageParam => ({ role: m.role, content: m.content })),
      ...(system ? { system } : {}),
      ...(this.options.effort ? { output_config: { effort: this.options.effort } } : {}),
      ...(useFallbacks ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
    }

    let response: Anthropic.Beta.BetaMessage
    try {
      response = await this.client.beta.messages.create(params, { signal })
    } catch (err) {
      if (err instanceof Anthropic.RateLimitError)
        throw new AiError('rate_limited', err.message, { cause: err })
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
        throw new AiError('auth', err.message, { cause: err })
      }
      if (err instanceof Anthropic.APIError) {
        throw new AiError('failed', `Claude API 返回 ${err.status ?? '错误'}：${err.message}`, { cause: err })
      }
      throw err
    }

    // 整条链上的模型都拒答时才会走到这里
    if (response.stop_reason === 'refusal') throw new AiError('refused', '模型拒绝回答')
    const text = response.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('')
    return {
      text,
      model: response.model,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    }
  }
}
