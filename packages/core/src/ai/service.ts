import { AiError, type AiProvider, type AiService } from '@meijiji/sdk'
import type { CoreLogger } from '../logger.ts'

/** 单次请求的超时：思考型模型回复较慢，给足时间 */
const TIMEOUT_MS = 3 * 60_000

export function createAiService(provider: AiProvider | undefined, logger: CoreLogger): AiService {
  return {
    available: provider !== undefined,
    model: provider?.model,
    async chat(messages, options = {}) {
      if (!provider) throw new AiError('unavailable', '平台没有配置 AI 服务')
      if (messages.length === 0 || messages[0]?.role !== 'user') {
        throw new AiError('failed', '对话必须以 user 消息开头')
      }
      const timeout = AbortSignal.timeout(TIMEOUT_MS)
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
      try {
        return await provider.chat(messages, { ...options, signal })
      } catch (err) {
        if (err instanceof AiError) {
          if (err.kind !== 'refused') logger.warn(`AI 请求失败（${err.kind}）：${err.message}`)
          throw err
        }
        const message = timeout.aborted ? 'AI 请求超时' : err instanceof Error ? err.message : String(err)
        logger.warn(`AI 请求失败：${message}`)
        throw new AiError('failed', message, { cause: err })
      }
    },
  }
}
