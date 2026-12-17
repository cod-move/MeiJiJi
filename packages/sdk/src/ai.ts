/** 一条对话消息。系统提示词通过 AiChatOptions.system 传入 */
export interface AiMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface AiChatOptions {
  /** 系统提示词 */
  system?: string
  /** 回复的最大 token 数；不填由平台按模型决定 */
  maxTokens?: number
  signal?: AbortSignal
}

export interface AiReply {
  text: string
  /** 实际回复的模型（可能因为自动换模型而和配置的不同） */
  model: string
  inputTokens?: number
  outputTokens?: number
}

/** 一个大模型服务的接入方式。平台自带 OpenAI 兼容接口和 Claude 原生接口，也可以自己实现 */
export interface AiProvider {
  /** 例如 openai、anthropic */
  readonly name: string
  readonly model: string
  chat(messages: AiMessage[], options: AiChatOptions): Promise<AiReply>
}

/**
 * - unavailable：部署者没有配置 AI
 * - refused：模型拒绝回答（内容安全）
 * - rate_limited：请求太频繁或额度用完
 * - auth：密钥错误或没有权限
 * - failed：其他错误（网络、超时、服务端错误）
 */
export type AiErrorKind = 'unavailable' | 'refused' | 'rate_limited' | 'auth' | 'failed'

export class AiError extends Error {
  override name = 'AiError'
  constructor(
    readonly kind: AiErrorKind,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
  }
}

/** 插件拿到的 AI 服务 */
export interface AiService {
  /** 部署者是否配置了 AI */
  readonly available: boolean
  /** 配置的模型名；没有配置时为 undefined */
  readonly model: string | undefined
  /**
   * 发起一轮对话。messages 必须以 user 开头、user 和 assistant 交替。
   * 出错时抛出 AiError，可以按 kind 给用户不同的提示。
   */
  chat(messages: AiMessage[], options?: AiChatOptions): Promise<AiReply>
}
