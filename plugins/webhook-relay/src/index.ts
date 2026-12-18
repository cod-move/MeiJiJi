import { randomBytes } from 'node:crypto'
import { definePlugin, escapeHtml, GrammyError, truncate } from '@meijiji/sdk'
import { formatGithubEvent } from './github'

export { formatGithubEvent } from './github'

const MAX_HOOKS_PER_CHAT = 10
/** 每个地址每分钟最多推送多少条 */
const RATE_LIMIT = 20
const RATE_WINDOW = 60_000
/** 群里显示地址的消息多久后自动删除（地址里有密钥） */
const DELETE_AFTER = 2 * 60_000
const NAME_PATTERN = /^[\w-]{1,32}$/

interface Hook {
  chatId: number
  name: string
  createdBy: number
}

type Parsed =
  | { text: string; parseMode?: 'HTML' | 'MarkdownV2'; silent?: boolean }
  | { ignored: true }
  | { error: string }

/** 解析推送请求：GitHub 事件、JSON {text, parse_mode, silent}、或者纯文本 */
export async function parsePush(req: Request): Promise<Parsed> {
  const type = req.headers.get('content-type') ?? ''
  const raw = await req.text()

  const githubEvent = req.headers.get('x-github-event')
  if (githubEvent) {
    let payload: unknown
    try {
      payload = JSON.parse(type.includes('form') ? (new URLSearchParams(raw).get('payload') ?? '') : raw)
    } catch {
      return { error: 'invalid GitHub payload' }
    }
    const text = formatGithubEvent(githubEvent, payload as Record<string, unknown>)
    return text ? { text: truncate(text, 4096), parseMode: 'HTML' } : { ignored: true }
  }

  if (type.includes('json')) {
    let body: Record<string, unknown>
    try {
      body = JSON.parse(raw)
    } catch {
      return { error: 'invalid JSON' }
    }
    if (typeof body.text !== 'string' || !body.text.trim()) return { error: 'missing "text"' }
    const parseMode = body.parse_mode
    if (parseMode !== undefined && parseMode !== 'HTML' && parseMode !== 'MarkdownV2') {
      return { error: '"parse_mode" must be HTML or MarkdownV2' }
    }
    // 带格式的文本不能随便截断（会切坏标签），超长直接报错
    if (parseMode && body.text.length > 4096) return { error: 'text longer than 4096 characters' }
    return { text: truncate(body.text, 4096), parseMode, silent: body.silent === true }
  }

  if (!raw.trim()) return { error: 'empty body' }
  return { text: truncate(raw, 4096) }
}

export default definePlugin({
  id: 'webhook-relay',
  name: 'Webhook 推送',
  version: '0.1.0',
  description: '通过 HTTP 把消息推送到群里，支持 GitHub 事件',
  scope: ['private', 'group', 'supergroup'],

  locales: {
    'zh-CN': {
      usage:
        '用法：\n/webhook new [名称] — 创建推送地址\n/webhook list — 查看本聊天的推送地址\n/webhook del <名称> — 删除',
      noPublicUrl: '平台没有配置公网地址（PUBLIC_URL），无法接收推送。请联系 Bot 的部署者。',
      badName: '名称只能包含字母、数字、下划线和短横线，最多 32 个字符。',
      exists: '已经有名为 {name} 的推送地址了。',
      tooMany: '每个聊天最多 {max} 个推送地址。',
      created:
        '🔗 已创建推送地址 <b>{name}</b>：\n<code>{url}</code>\n\n用法：向这个地址 POST JSON <code>{"text": "内容"}</code>（可选 <code>parse_mode</code>、<code>silent</code>）或纯文本；也可以直接填到 GitHub 仓库的 Webhooks 设置里（Content type 选 application/json）。',
      list: '本聊天的推送地址：\n{items}',
      empty: '本聊天还没有推送地址，发送 /webhook new 创建。',
      secretNote: '\n\n⚠️ 地址里含有密钥，知道地址的人都能往这里发消息。',
      autoDelete: '这条消息 2 分钟后自动删除。',
      deleted: '已删除推送地址 {name}。',
      notFound: '没有名为 {name} 的推送地址。',
    },
    en: {
      usage:
        'Usage:\n/webhook new [name] — create a push URL\n/webhook list — list push URLs of this chat\n/webhook del <name> — delete one',
      noPublicUrl: 'The platform has no public URL (PUBLIC_URL) configured, so it cannot receive pushes.',
      badName: 'Names may contain letters, digits, _ and -, up to 32 characters.',
      exists: 'A push URL named {name} already exists.',
      tooMany: 'Each chat can have at most {max} push URLs.',
      created:
        '🔗 Push URL <b>{name}</b> created:\n<code>{url}</code>\n\nPOST JSON <code>{"text": "..."}</code> (optional <code>parse_mode</code>, <code>silent</code>) or plain text to it, or use it as a GitHub repository webhook (content type application/json).',
      list: 'Push URLs of this chat:\n{items}',
      empty: 'No push URLs yet. Send /webhook new to create one.',
      secretNote: '\n\n⚠️ The URL contains a secret: anyone who knows it can post here.',
      autoDelete: 'This message will be deleted in 2 minutes.',
      deleted: 'Push URL {name} deleted.',
      notFound: 'No push URL named {name}.',
    },
  },

  setup({ command, kv, http, send, schedule, i18n, logger, isEnabled }) {
    const hookKey = (token: string) => `hook:${token}`
    /** 每个聊天的推送地址：名称 → token */
    const chatHooks = async (chatId: number) =>
      (await kv.chat(chatId).get<Record<string, string>>('hooks')) ?? {}

    schedule.handle<{ chatId: number; messageId: number }>('delete', async ({ api }, p) => {
      await api.deleteMessage(p.chatId, p.messageId).catch(() => {})
    })

    command('webhook', { description: '管理推送地址（Webhook）', role: 'admin' }, async (ctx) => {
      const [sub = '', arg = ''] = ctx.match.trim().split(/\s+/)
      const chatId = ctx.chat.id
      const hooks = await chatHooks(chatId)

      /** 发送含有地址的消息；在群里 2 分钟后自动删除 */
      const replySecret = async (text: string) => {
        const inGroup = ctx.chat.type !== 'private'
        const note = i18n.t(ctx, 'secretNote') + (inGroup ? ` ${i18n.t(ctx, 'autoDelete')}` : '')
        const msg = await ctx.reply(text + note, {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
        })
        if (inGroup) await schedule.after(DELETE_AFTER, 'delete', { chatId, messageId: msg.message_id })
      }

      if (sub === 'new') {
        if (!http.url('/')) return ctx.reply(i18n.t(ctx, 'noPublicUrl'))
        const name = arg || `hook${Object.keys(hooks).length + 1}`
        if (!NAME_PATTERN.test(name)) return ctx.reply(i18n.t(ctx, 'badName'))
        if (hooks[name]) return ctx.reply(i18n.t(ctx, 'exists', { name }))
        if (Object.keys(hooks).length >= MAX_HOOKS_PER_CHAT) {
          return ctx.reply(i18n.t(ctx, 'tooMany', { max: MAX_HOOKS_PER_CHAT }))
        }
        const token = randomBytes(18).toString('base64url')
        await kv.global.set(hookKey(token), { chatId, name, createdBy: ctx.from?.id ?? 0 } satisfies Hook)
        await kv.chat(chatId).set('hooks', { ...hooks, [name]: token })
        return replySecret(
          i18n.t(ctx, 'created', {
            name: escapeHtml(name),
            url: escapeHtml(http.url(`/hook/${token}`) ?? ''),
          }),
        )
      }

      if (sub === 'list') {
        const names = Object.keys(hooks)
        if (names.length === 0) return ctx.reply(i18n.t(ctx, 'empty'))
        const items = names
          .map(
            (n) =>
              `• <b>${escapeHtml(n)}</b>\n<code>${escapeHtml(http.url(`/hook/${hooks[n]}`) ?? '')}</code>`,
          )
          .join('\n')
        return replySecret(i18n.t(ctx, 'list', { items }))
      }

      if (sub === 'del' || sub === 'delete') {
        const token = hooks[arg]
        if (!token) return ctx.reply(i18n.t(ctx, 'notFound', { name: arg }))
        await kv.global.delete(hookKey(token))
        const { [arg]: _, ...rest } = hooks
        await kv.chat(chatId).set('hooks', rest)
        return ctx.reply(i18n.t(ctx, 'deleted', { name: arg }))
      }

      return ctx.reply(i18n.t(ctx, 'usage'))
    })

    http.post('/hook/:token', async (req, { token = '' }) => {
      const hook = await kv.global.get<Hook>(hookKey(token))
      if (!hook) return Response.json({ ok: false, error: 'unknown hook' }, { status: 404 })
      if (!(await isEnabled(hook.chatId))) {
        return Response.json({ ok: false, error: 'plugin disabled in this chat' }, { status: 403 })
      }

      // 固定窗口限流，计数存在存储里，多实例部署时各进程共享
      if ((await kv.global.incr(`rate:${token}`, { ttl: RATE_WINDOW })) > RATE_LIMIT) {
        return Response.json(
          { ok: false, error: 'too many requests' },
          { status: 429, headers: { 'retry-after': '60' } },
        )
      }

      const parsed = await parsePush(req)
      if ('error' in parsed) return Response.json({ ok: false, error: parsed.error }, { status: 400 })
      if ('ignored' in parsed) return Response.json({ ok: true, ignored: true })

      try {
        const msg = await send.message(hook.chatId, parsed.text, {
          parse_mode: parsed.parseMode,
          disable_notification: parsed.silent,
          link_preview_options: { is_disabled: true },
        })
        return Response.json({ ok: true, message_id: msg.message_id })
      } catch (err) {
        if (!(err instanceof GrammyError)) throw err
        logger.warn(`推送到聊天 ${hook.chatId}（${hook.name}）失败：${err.description}`)
        // 403：Bot 已被移出群或被用户停用
        const status = err.error_code === 403 ? 410 : 400
        return Response.json({ ok: false, error: err.description }, { status })
      }
    })
  },
})
