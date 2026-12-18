import type { AiProvider } from '@meijiji/sdk'
import { AnthropicProvider, type ClaudeEffort } from './anthropic.ts'
import { OpenAiCompatibleProvider } from './openai.ts'

export {
  type AnthropicOptions,
  AnthropicProvider,
  type ClaudeEffort,
  DEFAULT_CLAUDE_MODEL,
} from './anthropic.ts'
export { type OpenAiCompatibleOptions, OpenAiCompatibleProvider } from './openai.ts'
export { createAiService } from './service.ts'

export interface AiProviderConfig {
  provider: 'openai' | 'anthropic'
  apiKey?: string
  baseUrl?: string
  model?: string
  maxTokens?: number
  /** 只对 anthropic 有效 */
  effort?: ClaudeEffort
  /** 只对 anthropic 有效，默认 true */
  fallbacks?: boolean
}

/** 按配置创建 AI 接入（apps/server 从环境变量读取配置后调用） */
export function createAiProvider(config: AiProviderConfig): AiProvider {
  if (config.provider === 'anthropic') {
    return new AnthropicProvider(config)
  }
  if (!config.baseUrl)
    throw new Error('OpenAI 兼容接口需要接口地址（AI_BASE_URL），例如 https://api.deepseek.com/v1')
  return new OpenAiCompatibleProvider({ ...config, baseUrl: config.baseUrl, model: config.model ?? '' })
}
