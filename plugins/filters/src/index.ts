import { createHash } from 'node:crypto'
import {
  commandInput,
  DataViewError,
  definePlugin,
  describeRich,
  displayName,
  InlineKeyboard,
  isEmptyRich,
  type MeijijiContext,
  paginate,
  type RichMessage,
  richFromInput,
  richMessage,
  sendRich,
  toRichMessage,
  truncate,
  z,
} from '@meijiji/sdk'

export const MATCH_MODES = ['contains', 'exact'] as const
export type MatchMode = (typeof MATCH_MODES)[number]

export interface FilterEntry {
  reply: RichMessage
  match: MatchMode
}

/** 存储格式；旧版本只存了回复文字 */
type Stored = Record<string, FilterEntry | string>

const normalize = (value: FilterEntry | string): FilterEntry =>
  typeof value === 'string'
    ? { reply: toRichMessage(value), match: 'contains' }
    : { reply: toRichMessage(value.reply), match: value.match === 'exact' ? 'exact' : 'contains' }

/**
 * 解析 “关键词 回复内容”。关键词含空格时用引号包起来：/filter "早上好 呀" 早！
 * 关键词前加 = 表示整条消息完全相同才回复：/filter =签到 请发送 /checkin
 * 返回的关键词已转为小写；offset 是回复内容在 args 里的起始位置（用于保留格式）。
 */
export function parseFilterArgs(
  args: string,
): { keyword: string; reply: string; match: MatchMode; offset: number } | null {
  const lead = args.length - args.trimStart().length
  const text = args.trim()
  const exact = text.startsWith('=')
  const body = exact ? text.slice(1) : text
  const shift = lead + (exact ? 1 : 0)
  const match: MatchMode = exact ? 'exact' : 'contains'
  const quoted = /^["“](.+?)["”](?:(\s+)([\s\S]*))?$/.exec(body)
  if (quoted) {
    const keyword = (quoted[1] ?? '').trim().toLowerCase()
    const offset = shift + body.length - (quoted[3] ?? '').length
    return { keyword, reply: (quoted[3] ?? '').trimEnd(), match, offset }
  }
  const plain = /^(\S+)(?:(\s+)([\s\S]*))?$/.exec(body)
  if (!plain) return null
  const offset = shift + body.length - (plain[3] ?? '').length
  return { keyword: (plain[1] ?? '').toLowerCase(), reply: (plain[3] ?? '').trimEnd(), match, offset }
}

/** 消息命中的关键词：完全相同的优先，其次是最长的包含关键词（避免“早”抢走“早上好”） */
export function findFilter(filters: Record<string, FilterEntry>, text: string): string | undefined {
  const lower = text.trim().toLowerCase()
  if (filters[lower]?.match === 'exact') return lower
  return Object.keys(filters)
    .filter((k) => filters[k]?.match === 'contains')
    .sort((a, b) => b.length - a.length)
    .find((k) => lower.includes(k))
}

/** 按钮里放不下长关键词，用短哈希代替 */
const shortHash = (keyword: string) => createHash('sha1').update(keyword).digest('hex').slice(0, 10)

const form = z.object({
  keyword: z.string().trim().min(1).max(100).default('').describe('关键词（不区分大小写）'),
  match: z
    .enum(MATCH_MODES)
    .default('contains')
    .describe('匹配方式：“包含关键词”是消息里出现关键词就回复；“完全相同”是整条消息和关键词一样才回复')
    .meta({ labels: { contains: '包含关键词', exact: '完全相同' } }),
  reply: richMessage().describe(
    '回复内容：文字、图片、链接按钮可以任意组合。可用变量：{name} 发送者名字、{chat} 群名',
  ),
})

export default definePlugin({
  id: 'filters',
  name: '关键词回复',
  version: '0.2.0',
  description: '消息包含关键词时自动回复（文字、图片、链接按钮）；群里需要 Bot 是管理员才能看到普通消息',
  scope: ['private', 'group', 'supergroup'],

  config: z.object({
    maxFilters: z.number().int().min(1).max(1000).default(200).describe('每个聊天最多多少条关键词回复'),
  }),

  locales: {
    'zh-CN': {
      usage:
        '用法：/filter 关键词 回复内容\n关键词含空格时用引号：/filter "早上好 呀" 早！\n关键词前加 = 表示整条消息完全相同才回复：/filter =规则 请看置顶\n加按钮：单独一行写 [按钮文字](https://链接)\n加图片：回复一张图片发送 /filter 关键词\n回复内容可用变量：{name} 发送者名字、{chat} 群名',
      full: '❌ 关键词回复已达上限 {max} 条，请先删除一些',
      added: '✅ 已添加关键词回复：{keyword}',
      badButton: '❌ 按钮链接无效：{url}\n链接要以 https://、http:// 或 tg:// 开头',
      stopUsage: '用法：/stop 关键词',
      notFound: '没有关键词回复：{keyword}',
      removed: '🗑 已删除关键词回复：{keyword}',
      list: '关键词回复（{count}）：',
      listAdmin: '点按钮删除对应的关键词回复',
      empty: '还没有关键词回复',
      exists: '关键词已经存在：{keyword}',
      adminOnly: '只有管理员可以删除',
    },
    en: {
      usage:
        'Usage: /filter <keyword> <reply>\nQuote keywords with spaces: /filter "good morning" Hi!\nPrefix = to match the whole message only: /filter =rules See the pinned message\nButtons: put [Button text](https://link) on its own line\nImage: reply to a photo with /filter <keyword>\nVariables: {name} sender name, {chat} group title',
      full: '❌ The limit of {max} keyword replies is reached. Remove some first',
      added: '✅ Keyword reply added: {keyword}',
      badButton: '❌ Invalid button link: {url}\nLinks must start with https://, http:// or tg://',
      stopUsage: 'Usage: /stop <keyword>',
      notFound: 'No keyword reply: {keyword}',
      removed: '🗑 Keyword reply removed: {keyword}',
      list: 'Keyword replies ({count}):',
      listAdmin: 'Tap a button to remove that keyword reply',
      empty: 'No keyword replies yet',
      exists: 'Keyword already exists: {keyword}',
      adminOnly: 'Only admins can remove keyword replies',
    },
  },

  setup({ composer, command, config, kv, dataView, i18n }) {
    const load = async (chatId: number): Promise<Record<string, FilterEntry>> => {
      const stored = (await kv.chat(chatId).get<Stored>('filters')) ?? {}
      return Object.fromEntries(Object.entries(stored).map(([k, v]) => [k, normalize(v)]))
    }
    const store = (chatId: number, filters: Record<string, FilterEntry>) =>
      kv.chat(chatId).set('filters', filters)

    dataView({
      id: 'filters',
      title: '关键词回复',
      createLabel: '添加关键词',
      columns: [
        { key: 'keyword', label: '关键词' },
        { key: 'match', label: '匹配方式' },
        { key: 'reply', label: '回复内容' },
      ],
      async list(chatId, options) {
        const all = Object.entries(await load(chatId)).sort(([a], [b]) => a.localeCompare(b))
        const { items, total } = paginate(all, options, ([keyword, entry]) => [keyword, entry.reply.text])
        return {
          total,
          items: items.map(([keyword, entry]) => ({
            key: keyword,
            values: {
              keyword,
              match: entry.match === 'exact' ? '完全相同' : '包含',
              reply: truncate(describeRich(entry.reply), 300),
            },
          })),
        }
      },
      async remove(chatId, keyword) {
        const filters = await load(chatId)
        if (!(keyword in filters)) return false
        delete filters[keyword]
        await store(chatId, filters)
        return true
      },
      form,
      async load(chatId, keyword) {
        const entry = (await load(chatId))[keyword]
        return entry && { keyword, match: entry.match, reply: entry.reply }
      },
      async save(chatId, key, values) {
        const keyword = values.keyword.toLowerCase()
        if (isEmptyRich(values.reply)) throw new DataViewError('请填写回复内容（文字或图片）')
        const filters = await load(chatId)
        if (keyword !== key && keyword in filters) throw new DataViewError(`关键词已经存在：${keyword}`)
        const { maxFilters } = await config.get(chatId)
        if (key === null && Object.keys(filters).length >= maxFilters)
          throw new DataViewError(`关键词回复已达上限 ${maxFilters} 条`)
        if (key !== null) delete filters[key]
        filters[keyword] = { reply: values.reply, match: values.match }
        await store(chatId, filters)
        return keyword
      },
    })

    command(
      'filter',
      { description: '添加关键词回复：/filter 关键词 回复内容（或回复一条消息）', role: 'admin' },
      async (ctx) => {
        const input = commandInput(ctx)
        const parsed = parseFilterArgs(input.text)
        if (!parsed?.keyword) return ctx.reply(i18n.t(ctx, 'usage'))
        // 回复内容的格式位置换算成相对于回复内容
        const reply = {
          text: input.text.slice(parsed.offset),
          entities: input.entities
            .filter((e) => e.offset >= parsed.offset)
            .map((e) => ({ ...e, offset: e.offset - parsed.offset })),
        }
        const { message, invalid } = richFromInput(reply, ctx.message?.reply_to_message)
        if (invalid.length) return ctx.reply(i18n.t(ctx, 'badButton', { url: invalid[0] ?? '' }))
        if (isEmptyRich(message)) return ctx.reply(i18n.t(ctx, 'usage'))

        const filters = await load(ctx.chat.id)
        const cfg = await config.get(ctx)
        if (!(parsed.keyword in filters) && Object.keys(filters).length >= cfg.maxFilters) {
          return ctx.reply(i18n.t(ctx, 'full', { max: cfg.maxFilters }))
        }
        filters[parsed.keyword] = { reply: message, match: parsed.match }
        await store(ctx.chat.id, filters)
        await ctx.reply(i18n.t(ctx, 'added', { keyword: parsed.keyword }))
      },
    )

    command('stop', { description: '删除关键词回复：/stop 关键词', role: 'admin' }, async (ctx) => {
      const keyword = parseFilterArgs(ctx.match)?.keyword
      if (!keyword) return ctx.reply(i18n.t(ctx, 'stopUsage'))
      const filters = await load(ctx.chat.id)
      if (!(keyword in filters)) return ctx.reply(i18n.t(ctx, 'notFound', { keyword }))
      delete filters[keyword]
      await store(ctx.chat.id, filters)
      await ctx.reply(i18n.t(ctx, 'removed', { keyword }))
    })

    /** 关键词列表；管理员看到的列表每个关键词带一个删除按钮 */
    const listView = (ctx: MeijijiContext, filters: Record<string, FilterEntry>, admin: boolean) => {
      const keywords = Object.keys(filters).sort((a, b) => a.localeCompare(b))
      if (keywords.length === 0) return { text: i18n.t(ctx, 'empty'), keyboard: undefined }
      const lines = keywords.map((k) => `• ${filters[k]?.match === 'exact' ? `=${k}` : k}`)
      let text = `${i18n.t(ctx, 'list', { count: keywords.length })}\n${lines.join('\n')}`
      if (!admin) return { text, keyboard: undefined }
      text += `\n\n${i18n.t(ctx, 'listAdmin')}`
      const keyboard = new InlineKeyboard()
      // 按钮最多显示 50 个，更多的请到后台管理
      keywords.slice(0, 50).forEach((k, i) => {
        keyboard.text(`🗑 ${truncate(k, 20)}`, `flt:d:${shortHash(k)}`)
        if (i % 2 === 1) keyboard.row()
      })
      return { text, keyboard }
    }

    command('filters', { description: '查看本聊天的关键词回复' }, async (ctx) => {
      const admin = ctx.chat.type === 'private' || (await ctx.meijiji.hasRole('admin'))
      const { text, keyboard } = listView(ctx, await load(ctx.chat.id), admin)
      await ctx.reply(text, keyboard ? { reply_markup: keyboard } : {})
    })

    composer.callbackQuery(/^flt:d:([0-9a-f]{10})$/, async (ctx) => {
      const chat = ctx.chat
      if (!chat) return ctx.answerCallbackQuery()
      if (chat.type !== 'private' && !(await ctx.meijiji.hasRole('admin'))) {
        return ctx.answerCallbackQuery({ text: i18n.t(ctx, 'adminOnly'), show_alert: true })
      }
      const filters = await load(chat.id)
      const keyword = Object.keys(filters).find((k) => shortHash(k) === ctx.match[1])
      if (keyword !== undefined) {
        delete filters[keyword]
        await store(chat.id, filters)
      }
      await ctx.answerCallbackQuery({
        text: keyword === undefined ? undefined : i18n.t(ctx, 'removed', { keyword }),
      })
      const { text, keyboard } = listView(ctx, filters, true)
      await ctx.editMessageText(text, keyboard ? { reply_markup: keyboard } : {}).catch(() => {})
    })

    composer.on(['message:text', 'message:caption'], async (ctx: MeijijiContext, next) => {
      const message = ctx.message
      if (!message || !ctx.chat) return next()
      const text = message.text ?? message.caption ?? ''
      if (text.startsWith('/')) return next()
      const filters = await load(ctx.chat.id)
      const keyword = findFilter(filters, text)
      const entry = keyword === undefined ? undefined : filters[keyword]
      if (!entry) return next()
      await sendRich(ctx.api, ctx.chat.id, entry.reply, {
        vars: {
          name: ctx.from ? displayName(ctx.from) : '',
          chat: 'title' in ctx.chat ? (ctx.chat.title ?? '') : '',
        },
        replyTo: message.message_id,
        threadId: message.is_topic_message ? message.message_thread_id : undefined,
      })
    })
  },
})
