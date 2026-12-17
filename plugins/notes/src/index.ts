import { definePlugin, paginate, type TgpContext, truncate } from '@tgp/sdk'

type Notes = Record<string, string>

const NAME = /^[\p{L}\p{N}_-]{1,32}$/u
const HASHTAG = /^#([\p{L}\p{N}_-]{1,32})(?:\s|$)/u

export default definePlugin({
  id: 'notes',
  name: '笔记',
  version: '0.1.0',
  description: '保存常用回复（群规、教程链接等），用 /get 名称 或 #名称 调取',
  scope: ['private', 'group', 'supergroup'],

  setup({ composer, command, kv, dataView }) {
    const load = async (chatId: number) => (await kv.chat(chatId).get<Notes>('notes')) ?? {}

    dataView({
      id: 'notes',
      title: '笔记',
      columns: [
        { key: 'name', label: '名称' },
        { key: 'text', label: '内容' },
      ],
      async list(chatId, options) {
        const all = Object.entries(await load(chatId)).sort(([a], [b]) => a.localeCompare(b))
        const { items, total } = paginate(all, options, ([name, text]) => [name, text])
        return {
          total,
          items: items.map(([name, text]) => ({
            key: name,
            values: { name: `#${name}`, text: truncate(text, 300) },
          })),
        }
      },
      async remove(chatId, name) {
        const notes = await load(chatId)
        if (!(name in notes)) return false
        delete notes[name]
        await kv.chat(chatId).set('notes', notes)
        return true
      },
    })

    /** 发送笔记；如果触发消息是在回复别人，就回复那个人 */
    const sendNote = async (ctx: TgpContext, name: string) => {
      if (!ctx.chat) return false
      const text = (await load(ctx.chat.id))[name.toLowerCase()]
      if (text === undefined) return false
      const replyTo = ctx.msg?.reply_to_message?.message_id ?? ctx.msg?.message_id
      await ctx.reply(text, replyTo ? { reply_parameters: { message_id: replyTo } } : {})
      return true
    }

    command(
      'save',
      { description: '保存笔记：/save 名称 内容（或回复一条消息）', role: 'admin' },
      async (ctx) => {
        const [, name = '', content = ''] = /^(\S+)(?:\s+([\s\S]*))?$/.exec(ctx.match.trim()) ?? []
        const text = content.trim() || ctx.message?.reply_to_message?.text || ''
        if (!NAME.test(name) || !text) {
          await ctx.reply(
            '用法：/save 名称 内容\n也可以回复一条消息来保存它的文字\n名称只能包含文字、数字、下划线和短横线，最多 32 个字符',
          )
          return
        }
        const notes = await load(ctx.chat.id)
        notes[name.toLowerCase()] = text
        await kv.chat(ctx.chat.id).set('notes', notes)
        await ctx.reply(`✅ 已保存笔记 #${name.toLowerCase()}`)
      },
    )

    command('get', { description: '查看笔记：/get 名称' }, async (ctx) => {
      const name = ctx.match.trim()
      if (!name) {
        await ctx.reply('用法：/get 名称')
        return
      }
      if (!(await sendNote(ctx, name))) await ctx.reply(`没有笔记：${name}`)
    })

    command('notes', { description: '列出本聊天的所有笔记' }, async (ctx) => {
      const names = Object.keys(await load(ctx.chat.id)).sort()
      await ctx.reply(
        names.length
          ? `笔记（${names.length}），发送 #名称 查看：\n${names.map((n) => `#${n}`).join('  ')}`
          : '还没有笔记',
      )
    })

    command('clear', { description: '删除笔记：/clear 名称', role: 'admin' }, async (ctx) => {
      const name = ctx.match.trim().toLowerCase()
      const notes = await load(ctx.chat.id)
      if (!name || !(name in notes)) {
        await ctx.reply(name ? `没有笔记：${name}` : '用法：/clear 名称')
        return
      }
      delete notes[name]
      await kv.chat(ctx.chat.id).set('notes', notes)
      await ctx.reply(`🗑 已删除笔记 #${name}`)
    })

    composer.on('message:text', async (ctx, next) => {
      const match = HASHTAG.exec(ctx.message.text)
      if (match && (await sendNote(ctx, match[1] ?? ''))) return
      await next()
    })
  },
})
