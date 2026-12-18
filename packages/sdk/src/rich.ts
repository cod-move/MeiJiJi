/**
 * 富内容消息：文字（可选 HTML 格式）+ 图片/视频/动图/文件 + 链接按钮。
 * 欢迎语、关键词回复、笔记、定时发布等插件共用；后台会为它显示可视化编辑器。
 */
import { type Api, GrammyError } from 'grammy'
import type { InlineKeyboardButton, Message, MessageEntity } from 'grammy/types'
import { z } from 'zod'
import { escapeHtml, renderTemplate } from './utils.ts'

export const MEDIA_TYPES = ['photo', 'video', 'animation', 'document'] as const
export type MediaType = (typeof MEDIA_TYPES)[number]

/** Telegram 图片/视频说明文字的长度上限；超出时文字单独发一条 */
export const CAPTION_LIMIT = 1024

/** 按钮链接只允许 http(s) 和 tg:// */
export function isButtonUrl(url: string): boolean {
  return /^(https?:\/\/[^\s/$.?#][^\s]*|tg:\/\/\S+)$/i.test(url.trim())
}

const buttonSchema = z.object({
  text: z.string().trim().min(1).max(64),
  url: z.string().trim().max(512).refine(isButtonUrl, '按钮链接必须以 https://、http:// 或 tg:// 开头'),
})

const mediaSchema = z.object({
  type: z.enum(MEDIA_TYPES),
  /** Telegram 的 file_id，或者公网可以访问的 https 地址 */
  file: z.string().trim().min(1).max(2048),
})

export const richMessageSchema = z.object({
  text: z.string().max(4096).default(''),
  /** 文字按 Telegram 的 HTML 格式解析（<b>、<i>、<a href> 等） */
  html: z.boolean().default(false),
  media: mediaSchema.nullable().default(null),
  /** 按钮，每个内层数组是一行 */
  buttons: z.array(z.array(buttonSchema).min(1).max(8)).max(12).default([]),
  /** 是否显示链接预览 */
  preview: z.boolean().default(true),
})

export type RichMessage = z.output<typeof richMessageSchema>
export type RichButton = z.output<typeof buttonSchema>

/** 空的富内容消息 */
export const emptyRichMessage = (): RichMessage => richMessageSchema.parse({})

/** 纯文字也能当作富内容（兼容以前只存文字的数据，以及在群里用 /set 直接写文字） */
const richInput = z.preprocess(
  (value) => (typeof value === 'string' ? { text: value } : value),
  richMessageSchema,
)

/**
 * 配置项或后台表单里的富内容字段。后台显示可视化编辑器；在群里用 /set 设置时可以直接写文字。
 * 例：config: z.object({ message: richMessage().describe('欢迎消息') })
 */
export function richMessage(defaults: Partial<RichMessage> = {}) {
  return richInput.default(richMessageSchema.parse(defaults)).meta({ widget: 'rich-message' })
}

/** 把任意值（旧数据里的纯文字、缺字段的对象）整理成完整的富内容消息；无效时返回空消息 */
export function toRichMessage(value: unknown): RichMessage {
  const result = richInput.safeParse(value ?? {})
  return result.success ? result.data : emptyRichMessage()
}

/** 没有文字也没有媒体，发不出去 */
export function isEmptyRich(message: RichMessage): boolean {
  return !message.text.trim() && !message.media
}

/** 简短的文字描述，用在列表里，例如“[图片] 欢迎光临 · 2 个按钮” */
export function describeRich(message: RichMessage, labels = DEFAULT_LABELS): string {
  const parts: string[] = []
  if (message.media) parts.push(`[${labels[message.media.type]}]`)
  const text = message.html ? message.text.replace(/<[^>]+>/g, '') : message.text
  if (text.trim()) parts.push(text.trim().replace(/\s+/g, ' '))
  const count = message.buttons.flat().length
  if (count) parts.push(labels.buttons.replace('{count}', String(count)))
  return parts.join(' · ')
}

const DEFAULT_LABELS = {
  photo: '图片',
  video: '视频',
  animation: '动图',
  document: '文件',
  buttons: '{count} 个按钮',
}

/* ------------------------------------------------------------------ */
/* 发送                                                                */
/* ------------------------------------------------------------------ */

export interface SendRichOptions {
  /** 文字和按钮文字里的变量，例如 { name: 'Alice' } 替换 {name}；HTML 格式时自动转义 */
  vars?: Record<string, string | number>
  /** 回复哪条消息 */
  replyTo?: number
  /** 话题群的话题 ID */
  threadId?: number
  /** 静默发送 */
  silent?: boolean
}

const isParseError = (err: unknown) =>
  err instanceof GrammyError && err.error_code === 400 && /can't parse entities/i.test(err.description)

/**
 * 发送富内容消息，返回最后发出的那条消息；消息为空时什么都不发，返回 undefined。
 * HTML 格式写错时自动改成按纯文字发送，不会因为格式问题发不出去。
 */
export async function sendRich(
  api: Api,
  chatId: number | string,
  message: RichMessage,
  options: SendRichOptions = {},
): Promise<Message | undefined> {
  if (isEmptyRich(message)) return undefined
  const vars = options.vars ?? {}
  const fill = (text: string, html: boolean) =>
    html
      ? renderTemplate(
          text,
          Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, escapeHtml(String(v))])),
        )
      : renderTemplate(text, vars)

  const keyboard: InlineKeyboardButton[][] = message.buttons.map((row) =>
    row.map((b) => ({ text: renderTemplate(b.text, vars), url: b.url })),
  )
  const base = {
    ...(keyboard.length ? { reply_markup: { inline_keyboard: keyboard } } : {}),
    ...(options.replyTo
      ? { reply_parameters: { message_id: options.replyTo, allow_sending_without_reply: true } }
      : {}),
    ...(options.threadId ? { message_thread_id: options.threadId } : {}),
    ...(options.silent ? { disable_notification: true } : {}),
  }

  const send = async (html: boolean): Promise<Message> => {
    const text = fill(message.text, html).trim()
    const parse = html ? { parse_mode: 'HTML' as const } : {}
    const media = message.media
    if (!media) {
      return api.sendMessage(chatId, text, {
        ...base,
        ...parse,
        link_preview_options: { is_disabled: !message.preview },
      })
    }
    const fitsCaption = text.length <= CAPTION_LIMIT
    const caption = fitsCaption && text ? { caption: text, ...parse } : {}
    // 文字太长放不进说明：先发媒体，再把文字和按钮作为第二条消息发出
    const mediaExtra = fitsCaption ? { ...base, ...caption } : { ...base, reply_markup: undefined }
    const sent = await sendMedia(api, chatId, media.type, media.file, mediaExtra)
    if (fitsCaption) return sent
    return api.sendMessage(chatId, text, {
      ...base,
      ...parse,
      link_preview_options: { is_disabled: !message.preview },
    })
  }

  try {
    return await send(message.html)
  } catch (err) {
    if (message.html && isParseError(err)) return send(false)
    throw err
  }
}

function sendMedia(
  api: Api,
  chatId: number | string,
  type: MediaType,
  file: string,
  other: Record<string, unknown>,
): Promise<Message> {
  switch (type) {
    case 'photo':
      return api.sendPhoto(chatId, file, other)
    case 'video':
      return api.sendVideo(chatId, file, other)
    case 'animation':
      return api.sendAnimation(chatId, file, other)
    case 'document':
      return api.sendDocument(chatId, file, other)
  }
}

/* ------------------------------------------------------------------ */
/* 从 Telegram 消息和命令文字解析                                         */
/* ------------------------------------------------------------------ */

const BUTTON = /\[([^\]\n]{1,64})\]\(([^)\s]+)\)/g
const BUTTON_LINE = /^\s*(?:\[[^\]\n]{1,64}\]\([^)\s]+\)\s*)+$/

/**
 * 从文字里取出按钮行。按钮写在单独的行里：[按钮文字](https://example.com)，
 * 同一行写多个就是并排的按钮。返回去掉按钮行之后的文字。
 */
export function extractButtons(text: string): { text: string; buttons: RichButton[][]; invalid: string[] } {
  const buttons: RichButton[][] = []
  const invalid: string[] = []
  const rest: string[] = []
  for (const line of text.split('\n')) {
    if (!BUTTON_LINE.test(line)) {
      rest.push(line)
      continue
    }
    const row: RichButton[] = []
    for (const match of line.matchAll(BUTTON)) {
      const [, label = '', url = ''] = match
      if (isButtonUrl(url)) row.push({ text: label.trim(), url })
      else invalid.push(url)
    }
    if (row.length) buttons.push(row)
  }
  return { text: rest.join('\n').trim(), buttons, invalid }
}

const TAGS: Partial<Record<MessageEntity['type'], [string, string]>> = {
  bold: ['<b>', '</b>'],
  italic: ['<i>', '</i>'],
  underline: ['<u>', '</u>'],
  strikethrough: ['<s>', '</s>'],
  spoiler: ['<tg-spoiler>', '</tg-spoiler>'],
  code: ['<code>', '</code>'],
  blockquote: ['<blockquote>', '</blockquote>'],
  expandable_blockquote: ['<blockquote expandable>', '</blockquote>'],
}

function tagsFor(entity: MessageEntity): [string, string] | undefined {
  switch (entity.type) {
    case 'text_link':
      return [`<a href="${escapeHtml(entity.url)}">`, '</a>']
    case 'text_mention':
      return [`<a href="tg://user?id=${entity.user.id}">`, '</a>']
    case 'pre':
      return entity.language
        ? [`<pre><code class="language-${escapeHtml(entity.language)}">`, '</code></pre>']
        : ['<pre>', '</pre>']
    case 'custom_emoji':
      return [`<tg-emoji emoji-id="${escapeHtml(entity.custom_emoji_id)}">`, '</tg-emoji>']
    default:
      return TAGS[entity.type]
  }
}

/**
 * 把消息文字和格式（entities）转成 Telegram HTML，保留粗体、斜体、链接等格式。
 * 位置按 UTF-16 计算，和 Telegram 一致。
 */
export function entitiesToHtml(text: string, entities: readonly MessageEntity[] = []): string {
  const spans = entities
    .map((e) => ({ start: e.offset, end: e.offset + e.length, tags: tagsFor(e) }))
    .filter((s): s is { start: number; end: number; tags: [string, string] } => !!s.tags && s.end > s.start)
    .sort((a, b) => a.start - b.start || b.end - a.end)
  if (spans.length === 0) return escapeHtml(text)

  let out = ''
  const open: typeof spans = []
  let next = 0
  for (let i = 0; i <= text.length; i++) {
    // 先关闭在这里结束的格式；交叉的格式关掉后重新打开
    if (open.some((s) => s.end === i)) {
      const popped: typeof spans = []
      while (open.some((s) => s.end === i)) {
        const top = open.pop() as (typeof spans)[number]
        out += top.tags[1]
        popped.push(top)
      }
      for (const s of popped.reverse()) {
        if (s.end === i) continue
        out += s.tags[0]
        open.push(s)
      }
    }
    while (next < spans.length && spans[next]?.start === i) {
      const s = spans[next++] as (typeof spans)[number]
      out += s.tags[0]
      open.push(s)
    }
    if (i < text.length) out += escapeHtml(text[i] as string)
  }
  return out
}

/** 从 Telegram 消息里取出媒体（图片取最大的尺寸） */
export function mediaOf(message: Message): RichMessage['media'] {
  if (message.photo?.length)
    return { type: 'photo', file: (message.photo.at(-1) as { file_id: string }).file_id }
  if (message.animation) return { type: 'animation', file: message.animation.file_id }
  if (message.video) return { type: 'video', file: message.video.file_id }
  if (message.document) return { type: 'document', file: message.document.file_id }
  return null
}

/**
 * 根据命令文字和被回复的消息组成富内容：
 * - 命令文字里的 [按钮](链接) 行变成按钮；
 * - 被回复的消息里的图片/视频/文件作为媒体，它的文字（保留格式）在命令没写文字时作为内容；
 * - 命令文字本身的格式（粗体、链接等）也会保留。
 * entities 是命令文字的格式，offset 相对于 text 的开头。
 */
export function richFromInput(
  input: { text: string; entities?: readonly MessageEntity[] },
  replied?: Message,
): { message: RichMessage; invalid: string[] } {
  const { text: ownText, buttons, invalid } = extractButtons(input.text)
  const ownHasFormat = (input.entities ?? []).some((e) => tagsFor(e))
  let text = ownText
  let html = false
  if (ownText && ownHasFormat) {
    // 按钮行已经去掉，格式位置会变，所以只在没有按钮行时保留命令文字的格式
    if (buttons.length === 0 && invalid.length === 0) {
      text = entitiesToHtml(input.text.trim(), shiftEntities(input.text, input.entities ?? []))
      html = true
    }
  }
  const message = emptyRichMessage()
  if (replied) {
    message.media = mediaOf(replied)
    if (!text) {
      const source = replied.text ?? replied.caption ?? ''
      const entities = replied.entities ?? replied.caption_entities ?? []
      const extracted = extractButtons(source)
      if (extracted.buttons.length || extracted.invalid.length) {
        text = extracted.text
        buttons.push(...extracted.buttons)
      } else if (entities.some((e) => tagsFor(e))) {
        text = entitiesToHtml(source, entities)
        html = true
      } else text = source
    }
    const markup = replied.reply_markup?.inline_keyboard
    if (markup && buttons.length === 0) {
      for (const row of markup) {
        const urls = row.flatMap((b) => ('url' in b && b.url ? [{ text: b.text, url: b.url }] : []))
        if (urls.length) buttons.push(urls)
      }
    }
  }
  message.text = text
  message.html = html
  message.buttons = buttons.slice(0, 12).map((row) => row.slice(0, 8))
  return { message, invalid }
}

/**
 * 命令后面的文字和它的格式，格式的位置换算成相对于这段文字。
 * 例：/setwelcome 欢迎 *{name}* → { text: '欢迎 {name}', entities: [粗体] }
 */
export function commandInput(ctx: { message?: Message; channelPost?: Message; match: string }): {
  text: string
  entities: MessageEntity[]
} {
  const message = ctx.message ?? ctx.channelPost
  const full = message?.text ?? message?.caption ?? ''
  const match = typeof ctx.match === 'string' ? ctx.match : ''
  const start = match && full.endsWith(match) ? full.length - match.length : full.length
  const entities = (message?.entities ?? message?.caption_entities ?? [])
    .filter((e) => e.offset >= start)
    .map((e) => ({ ...e, offset: e.offset - start }))
  return { text: match, entities }
}

/** text 去掉首尾空白后，entities 的位置要跟着前移 */
function shiftEntities(text: string, entities: readonly MessageEntity[]): MessageEntity[] {
  const lead = text.length - text.trimStart().length
  return entities.map((e) => ({ ...e, offset: e.offset - lead }))
}
