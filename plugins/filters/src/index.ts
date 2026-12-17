import { definePlugin, displayName, paginate, renderTemplate, type TgpContext, truncate, z } from '@tgp/sdk'

type Filters = Record<string, string>

/**
 * 解析 “关键词 回复内容”。关键词含空格时用引号包起来：/filter "早上好 呀" 早！
 * 返回的关键词已转为小写。
 */
export function parseFilterArgs(args: string): { keyword: string; reply: string } | null {
  const text = args.trim()
  const quoted = /^["“](.+?)["”](?:\s+([\s\S]*))?$/.exec(text)
  if (quoted) return { keyword: (quoted[1] ?? '').trim().toLowerCase(), reply: (quoted[2] ?? '').trim() }
  const plain = /^(\S+)(?:\s+([\s\S]*))?$/.exec(text)
  if (!plain) return null
  return { keyword: (plain[1] ?? '').toLowerCase(), reply: (plain[2] ?? '').trim() }
}

export default definePlugin({
  id: 'filters',
  name: '关键词回复',
  version: '0.1.0',
  description: '消息包含关键词时自动回复；群里需要 Bot 是管理员才能看到普通消息',
  scope: ['private', 'group', 'supergroup'],

  config: z.object({
    maxFilters: z.number().int().min(1).max(1000).default(200).describe('每个聊天最多多少条关键词回复'),
  }),

  setup({ composer, command, config, kv, dataView }) {
    const load = async (chatId: number) => (await kv.chat(chatId).get<Filters>('filters')) ?? {}
    const store = (chatId: number, filters: Filters) => kv.chat(chatId).set('filters', filters)

    dataView({
      id: 'filters',
      title: '关键词回复',
      columns: [
        { key: 'keyword', label: '关键词' },
        { key: 'reply', label: '回复内容' },
      ],
      async list(chatId, options) {
        const all = Object.entries(await load(chatId)).sort(([a], [b]) => a.localeCompare(b))
        const { items, total } = paginate(all, options, ([keyword, reply]) => [keyword, reply])
        return {
          total,
          items: items.map(([keyword, reply]) => ({
            key: keyword,
            values: { keyword, reply: truncate(reply, 300) },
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
    })

    command(
      'filter',
      { description: '添加关键词回复：/filter 关键词 回复内容（或回复一条消息）', role: 'admin' },
      async (ctx) => {
        const parsed = parseFilterArgs(ctx.match)
        const reply = parsed?.reply || ctx.message?.reply_to_message?.text || ''
        if (!parsed?.keyword || !reply) {
          await ctx.reply(
            '用法：/filter 关键词 回复内容\n关键词含空格时用引号：/filter "早上好 呀" 早！\n也可以回复一条消息，用它的文字作为回复内容\n回复内容可用变量：{name} 发送者名字、{chat} 群名',
          )
          return
        }
        const filters = await load(ctx.chat.id)
        const cfg = await config.get(ctx)
        if (!(parsed.keyword in filters) && Object.keys(filters).length >= cfg.maxFilters) {
          await ctx.reply(`❌ 关键词回复已达上限 ${cfg.maxFilters} 条，请先用 /stop 删除一些`)
          return
        }
        filters[parsed.keyword] = reply
        await store(ctx.chat.id, filters)
        await ctx.reply(`✅ 已添加关键词回复：${parsed.keyword}`)
      },
    )

    command('stop', { description: '删除关键词回复：/stop 关键词', role: 'admin' }, async (ctx) => {
      const keyword = parseFilterArgs(ctx.match)?.keyword
      if (!keyword) {
        await ctx.reply('用法：/stop 关键词')
        return
      }
      const filters = await load(ctx.chat.id)
      if (!(keyword in filters)) {
        await ctx.reply(`没有关键词回复：${keyword}`)
        return
      }
      delete filters[keyword]
      await store(ctx.chat.id, filters)
      await ctx.reply(`🗑 已删除关键词回复：${keyword}`)
    })

    command('filters', { description: '查看本聊天的关键词回复' }, async (ctx) => {
      const keywords = Object.keys(await load(ctx.chat.id))
      await ctx.reply(
        keywords.length
          ? `关键词回复（${keywords.length}）：\n${keywords.map((k) => `• ${k}`).join('\n')}`
          : '还没有关键词回复',
      )
    })

    composer.on(['message:text', 'message:caption'], async (ctx: TgpContext, next) => {
      const message = ctx.message
      if (!message || !ctx.chat) return next()
      const text = (message.text ?? message.caption ?? '').toLowerCase()
      if (text.startsWith('/')) return next()
      const filters = await load(ctx.chat.id)
      // 长的关键词优先，避免“早”抢走“早上好”
      const keyword = Object.keys(filters)
        .sort((a, b) => b.length - a.length)
        .find((k) => text.includes(k))
      if (keyword === undefined) return next()
      const vars = {
        name: ctx.from ? displayName(ctx.from) : '',
        chat: 'title' in ctx.chat ? (ctx.chat.title ?? '') : '',
      }
      await ctx.reply(renderTemplate(filters[keyword] ?? '', vars), {
        reply_parameters: { message_id: message.message_id },
      })
    })
  },
})
