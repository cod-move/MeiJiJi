import { createHash } from 'node:crypto'
import {
  commandInput,
  DataViewError,
  definePlugin,
  describeRich,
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

/** 存储格式；旧版本只存了文字 */
type Stored = Record<string, RichMessage | string>
type Notes = Record<string, RichMessage>

/** 按钮里放不下长名称，用短哈希代替 */
const shortHash = (name: string) => createHash('sha1').update(name).digest('hex').slice(0, 10)

const NAME = /^[\p{L}\p{N}_-]{1,32}$/u
const HASHTAG = /^#([\p{L}\p{N}_-]{1,32})(?:\s|$)/u

export default definePlugin({
  id: 'notes',
  name: '笔记',
  version: '0.2.0',
  description: '保存常用回复（群规、教程链接等，可带图片和按钮），用 /get 名称 或 #名称 调取',
  scope: ['private', 'group', 'supergroup'],

  setup({ composer, command, kv, dataView }) {
    const load = async (chatId: number): Promise<Notes> => {
      const stored = (await kv.chat(chatId).get<Stored>('notes')) ?? {}
      return Object.fromEntries(Object.entries(stored).map(([k, v]) => [k, toRichMessage(v)]))
    }

    dataView({
      id: 'notes',
      title: '笔记',
      createLabel: '添加笔记',
      columns: [
        { key: 'name', label: '名称' },
        { key: 'text', label: '内容' },
      ],
      async list(chatId, options) {
        const all = Object.entries(await load(chatId)).sort(([a], [b]) => a.localeCompare(b))
        const { items, total } = paginate(all, options, ([name, note]) => [name, note.text])
        return {
          total,
          items: items.map(([name, note]) => ({
            key: name,
            values: { name: `#${name}`, text: truncate(describeRich(note), 300) },
          })),
        }
      },
      form: z.object({
        name: z
          .string()
          .trim()
          .regex(NAME, '名称只能包含文字、数字、下划线和短横线，最多 32 个字符')
          .default('')
          .describe('名称，成员发送 #名称 查看'),
        content: richMessage().describe('内容：文字、图片、链接按钮可以任意组合'),
      }),
      async load(chatId, name) {
        const note = (await load(chatId))[name]
        return note && { name, content: note }
      },
      async save(chatId, key, values) {
        const name = values.name.toLowerCase()
        if (isEmptyRich(values.content)) throw new DataViewError('请填写内容（文字或图片）')
        const notes = await load(chatId)
        if (name !== key && name in notes) throw new DataViewError(`笔记已经存在：#${name}`)
        if (key !== null) delete notes[key]
        notes[name] = values.content
        await kv.chat(chatId).set('notes', notes)
        return name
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
    const sendNote = async (ctx: MeijijiContext, name: string) => {
      if (!ctx.chat) return false
      const note = (await load(ctx.chat.id))[name.toLowerCase()]
      if (note === undefined) return false
      const replyTo = ctx.msg?.reply_to_message?.message_id ?? ctx.msg?.message_id
      await sendRich(ctx.api, ctx.chat.id, note, {
        replyTo,
        threadId: ctx.msg?.is_topic_message ? ctx.msg.message_thread_id : undefined,
      })
      return true
    }

    command(
      'save',
      { description: '保存笔记：/save 名称 内容（或回复一条消息）', role: 'admin' },
      async (ctx) => {
        const input = commandInput(ctx)
        const lead = input.text.length - input.text.trimStart().length
        const [, name = '', gap = ''] = /^(\S+)(\s*)/.exec(input.text.trimStart()) ?? []
        const offset = lead + name.length + gap.length
        const { message, invalid } = richFromInput(
          {
            text: input.text.slice(offset),
            entities: input.entities
              .filter((e) => e.offset >= offset)
              .map((e) => ({ ...e, offset: e.offset - offset })),
          },
          ctx.message?.reply_to_message,
        )
        if (invalid.length) {
          await ctx.reply(`❌ 按钮链接无效：${invalid[0]}\n链接要以 https://、http:// 或 tg:// 开头`)
          return
        }
        if (!NAME.test(name) || isEmptyRich(message)) {
          await ctx.reply(
            '用法：/save 名称 内容\n也可以回复一条消息（文字、图片或视频）来保存它\n加按钮：单独一行写 [按钮文字](https://链接)\n名称只能包含文字、数字、下划线和短横线，最多 32 个字符',
          )
          return
        }
        const notes = await load(ctx.chat.id)
        notes[name.toLowerCase()] = message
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
      if (names.length === 0) return ctx.reply('还没有笔记')
      // 每个笔记一个按钮，点一下就发出来（最多显示 50 个）
      const keyboard = new InlineKeyboard()
      names.slice(0, 50).forEach((n, i) => {
        keyboard.text(`#${truncate(n, 20)}`, `note:g:${shortHash(n)}`)
        if (i % 3 === 2) keyboard.row()
      })
      await ctx.reply(
        `笔记（${names.length}），点按钮或发送 #名称 查看：\n${names.map((n) => `#${n}`).join('  ')}`,
        {
          reply_markup: keyboard,
        },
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

    composer.callbackQuery(/^note:g:([0-9a-f]{10})$/, async (ctx) => {
      const chat = ctx.chat
      if (!chat) return ctx.answerCallbackQuery()
      const notes = await load(chat.id)
      const name = Object.keys(notes).find((n) => shortHash(n) === ctx.match[1])
      const note = name === undefined ? undefined : notes[name]
      if (!note) return ctx.answerCallbackQuery({ text: '这个笔记已经删除了', show_alert: true })
      await ctx.answerCallbackQuery()
      await sendRich(ctx.api, chat.id, note)
    })

    composer.on('message:text', async (ctx, next) => {
      const match = HASHTAG.exec(ctx.message.text)
      if (match && (await sendNote(ctx, match[1] ?? ''))) return
      await next()
    })
  },
})
