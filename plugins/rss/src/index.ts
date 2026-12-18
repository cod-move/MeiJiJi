import {
  definePlugin,
  escapeHtml,
  type FetchedText,
  fetchPublic,
  GrammyError,
  paginate,
  truncate,
} from '@meijiji/sdk'
import { type FeedItem, parseFeed } from './feed'

export { type Feed, type FeedItem, FeedParseError, parseFeed } from './feed'

/** 抓取订阅源的函数；测试时可以替换成假的 */
export type FeedFetcher = (url: string, headers: Record<string, string>) => Promise<FetchedText>

export interface RssOptions {
  fetch?: FeedFetcher
  /** 检查更新的间隔（分钟），默认 15 */
  intervalMinutes?: number
}

const MAX_SUBSCRIPTIONS_PER_CHAT = 20
/** 每次检查最多推送几条新内容，避免一次刷屏 */
const MAX_NEW_ITEMS = 5
/** 记住多少条推送过的内容 ID */
const MAX_SEEN = 500
/** 每分钟最多检查几个订阅源 */
const FEEDS_PER_TICK = 20

interface Tables {
  rss_feeds: {
    bot_id: string
    url: string
    title: string
    /** 推送过的内容 ID，JSON 数组 */
    seen: string
    etag: string | null
    last_modified: string | null
    next_check: number
    error_count: number
    last_error: string | null
  }
  rss_subscriptions: {
    bot_id: string
    chat_id: number
    url: string
    created_at: number
  }
}

const defaultFetch: FeedFetcher = (url, headers) =>
  fetchPublic(url, {
    headers: {
      'user-agent': 'meijiji-rss/0.1',
      accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
      ...headers,
    },
  })

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err))

export function createRssPlugin(options: RssOptions = {}) {
  const fetchFeed = options.fetch ?? defaultFetch
  const interval = (options.intervalMinutes ?? 15) * 60_000

  /** 抓取并解析；返回 null 表示 304 没有变化 */
  const load = async (url: string, cache: { etag?: string | null; lastModified?: string | null } = {}) => {
    const headers: Record<string, string> = {}
    if (cache.etag) headers['if-none-match'] = cache.etag
    if (cache.lastModified) headers['if-modified-since'] = cache.lastModified
    const res = await fetchFeed(url, headers)
    if (res.status === 304) return null
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`)
    return {
      feed: parseFeed(res.text),
      etag: res.headers.get('etag'),
      lastModified: res.headers.get('last-modified'),
    }
  }

  return definePlugin({
    id: 'rss',
    name: 'RSS 订阅',
    version: '0.1.0',
    description: '订阅 RSS / Atom，有新内容时推送到群里',
    scope: ['private', 'group', 'supergroup'],

    migrations: {
      '001_init': {
        async up(db) {
          await db.schema
            .createTable('rss_feeds')
            .addColumn('bot_id', 'text', (c) => c.notNull())
            .addColumn('url', 'text', (c) => c.notNull())
            .addColumn('title', 'text', (c) => c.notNull())
            .addColumn('seen', 'text', (c) => c.notNull())
            .addColumn('etag', 'text')
            .addColumn('last_modified', 'text')
            .addColumn('next_check', 'bigint', (c) => c.notNull())
            .addColumn('error_count', 'integer', (c) => c.notNull().defaultTo(0))
            .addColumn('last_error', 'text')
            .addPrimaryKeyConstraint('rss_feeds_pk', ['bot_id', 'url'])
            .execute()
          await db.schema
            .createIndex('rss_feeds_next')
            .on('rss_feeds')
            .columns(['bot_id', 'next_check'])
            .execute()
          await db.schema
            .createTable('rss_subscriptions')
            .addColumn('bot_id', 'text', (c) => c.notNull())
            .addColumn('chat_id', 'bigint', (c) => c.notNull())
            .addColumn('url', 'text', (c) => c.notNull())
            .addColumn('created_at', 'bigint', (c) => c.notNull())
            .addPrimaryKeyConstraint('rss_subscriptions_pk', ['bot_id', 'chat_id', 'url'])
            .execute()
          await db.schema
            .createIndex('rss_subscriptions_url')
            .on('rss_subscriptions')
            .columns(['bot_id', 'url'])
            .execute()
        },
      },
    },

    locales: {
      'zh-CN': {
        usage:
          '用法：\n/rss add <网址> — 订阅\n/rss list — 查看本聊天的订阅\n/rss del <序号或网址> — 取消订阅',
        badUrl: '请提供 http 或 https 开头的网址。',
        tooMany: '每个聊天最多订阅 {max} 个源。',
        already: '本聊天已经订阅过这个源了。',
        failed: '❌ 订阅失败：{error}',
        added: '✅ 已订阅 <b>{title}</b>（目前 {count} 条内容），之后有新内容会推送到这里。',
        list: '本聊天的订阅：\n{items}',
        empty: '本聊天还没有订阅，发送 /rss add <网址> 订阅。',
        broken: '⚠️ 最近抓取失败：{error}',
        removed: '已取消订阅 {title}。',
        notFound: '找不到这个订阅，发送 /rss list 查看序号。',
      },
      en: {
        usage:
          'Usage:\n/rss add <url> — subscribe\n/rss list — subscriptions of this chat\n/rss del <number or url> — unsubscribe',
        badUrl: 'Please give a URL starting with http or https.',
        tooMany: 'Each chat can subscribe to at most {max} feeds.',
        already: 'This chat is already subscribed to that feed.',
        failed: '❌ Could not subscribe: {error}',
        added: '✅ Subscribed to <b>{title}</b> ({count} items so far). New items will be posted here.',
        list: 'Subscriptions of this chat:\n{items}',
        empty: 'No subscriptions yet. Send /rss add <url> to subscribe.',
        broken: '⚠️ Recent fetches failed: {error}',
        removed: 'Unsubscribed from {title}.',
        notFound: 'Subscription not found. Send /rss list to see the numbers.',
      },
    },

    setup({ command, db: getDb, botId, schedule, send, i18n, now, logger, isEnabled, dataView }) {
      const db = getDb<Tables>()

      const listSubscriptions = (chatId: number) =>
        db
          .selectFrom('rss_subscriptions as s')
          .innerJoin('rss_feeds as f', (j) =>
            j.onRef('f.bot_id', '=', 's.bot_id').onRef('f.url', '=', 's.url'),
          )
          .select(['s.url', 'f.title', 'f.error_count', 'f.last_error'])
          .where('s.bot_id', '=', botId)
          .where('s.chat_id', '=', chatId)
          .orderBy('s.created_at')
          .orderBy('s.url')
          .execute()

      /** 取消订阅；没有聊天再订阅这个源时，连同源一起删除 */
      const unsubscribe = async (chatId: number, url: string) => {
        await db.transaction().execute(async (trx) => {
          await trx
            .deleteFrom('rss_subscriptions')
            .where('bot_id', '=', botId)
            .where('chat_id', '=', chatId)
            .where('url', '=', url)
            .execute()
          const left = await trx
            .selectFrom('rss_subscriptions')
            .select('chat_id')
            .where('bot_id', '=', botId)
            .where('url', '=', url)
            .executeTakeFirst()
          if (!left)
            await trx.deleteFrom('rss_feeds').where('bot_id', '=', botId).where('url', '=', url).execute()
        })
      }

      dataView({
        id: 'subscriptions',
        title: 'RSS 订阅',
        columns: [
          { key: 'title', label: '标题' },
          { key: 'url', label: '地址' },
          { key: 'status', label: '状态' },
        ],
        async list(chatId, options) {
          const subs = await listSubscriptions(chatId)
          const { items, total } = paginate(subs, options, (s) => [s.title, s.url])
          return {
            total,
            items: items.map((s) => ({
              key: s.url,
              values: {
                title: s.title,
                url: s.url,
                status: s.error_count > 0 ? `连续出错 ${s.error_count} 次：${s.last_error ?? ''}` : '正常',
              },
            })),
          }
        },
        async remove(chatId, url) {
          if (!(await listSubscriptions(chatId)).some((s) => s.url === url)) return false
          await unsubscribe(chatId, url)
          return true
        },
        removeConfirm: '取消订阅这个源？',
      })

      const formatItem = (feedTitle: string, item: FeedItem) => {
        const title = escapeHtml(truncate(item.title, 300))
        const body = item.link ? `<a href="${escapeHtml(item.link)}">${title}</a>` : title
        return `<b>${escapeHtml(truncate(feedTitle, 100))}</b>\n${body}`
      }

      command('rss', { description: '管理 RSS 订阅', role: 'admin' }, async (ctx) => {
        const [sub = '', arg = ''] = ctx.match.trim().split(/\s+/)
        const chatId = ctx.chat.id

        if (sub === 'add') {
          let url: string
          try {
            url = new URL(arg).toString()
            if (!/^https?:$/.test(new URL(url).protocol)) throw new Error()
          } catch {
            return ctx.reply(i18n.t(ctx, 'badUrl'))
          }
          const subs = await listSubscriptions(chatId)
          if (subs.some((s) => s.url === url)) return ctx.reply(i18n.t(ctx, 'already'))
          if (subs.length >= MAX_SUBSCRIPTIONS_PER_CHAT) {
            return ctx.reply(i18n.t(ctx, 'tooMany', { max: MAX_SUBSCRIPTIONS_PER_CHAT }))
          }

          let feed = await db
            .selectFrom('rss_feeds')
            .select(['title', 'seen'])
            .where('bot_id', '=', botId)
            .where('url', '=', url)
            .executeTakeFirst()
          let count = feed ? (JSON.parse(feed.seen) as string[]).length : 0
          if (!feed) {
            let loaded: Awaited<ReturnType<typeof load>>
            try {
              loaded = await load(url)
            } catch (err) {
              return ctx.reply(i18n.t(ctx, 'failed', { error: errorMessage(err) }))
            }
            if (!loaded) return ctx.reply(i18n.t(ctx, 'failed', { error: 'HTTP 304' }))
            // 订阅时已有的内容都算推送过，只推送之后的新内容
            const seen = loaded.feed.items.map((i) => i.id).slice(0, MAX_SEEN)
            feed = { title: loaded.feed.title || new URL(url).hostname, seen: JSON.stringify(seen) }
            count = loaded.feed.items.length
            await db
              .insertInto('rss_feeds')
              .values({
                bot_id: botId,
                url,
                title: feed.title,
                seen: feed.seen,
                etag: loaded.etag,
                last_modified: loaded.lastModified,
                next_check: now() + interval,
                error_count: 0,
                last_error: null,
              })
              .execute()
          }
          await db
            .insertInto('rss_subscriptions')
            .values({ bot_id: botId, chat_id: chatId, url, created_at: now() })
            .execute()
          return ctx.reply(i18n.t(ctx, 'added', { title: escapeHtml(feed.title), count }), {
            parse_mode: 'HTML',
          })
        }

        if (sub === 'list' || sub === '') {
          const subs = await listSubscriptions(chatId)
          if (subs.length === 0) return ctx.reply(sub ? i18n.t(ctx, 'empty') : i18n.t(ctx, 'usage'))
          const items = subs
            .map((s, i) => {
              const line = `${i + 1}. <a href="${escapeHtml(s.url)}">${escapeHtml(s.title)}</a>`
              return s.error_count >= 3
                ? `${line}\n    ${i18n.t(ctx, 'broken', { error: escapeHtml(s.last_error ?? '') })}`
                : line
            })
            .join('\n')
          return ctx.reply(i18n.t(ctx, 'list', { items }), {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
          })
        }

        if (sub === 'del' || sub === 'delete') {
          const subs = await listSubscriptions(chatId)
          const target = /^\d+$/.test(arg)
            ? subs[Number(arg) - 1]
            : subs.find((s) => s.url === arg || s.url === `${arg}/`)
          if (!target) return ctx.reply(i18n.t(ctx, 'notFound'))
          await unsubscribe(chatId, target.url)
          return ctx.reply(i18n.t(ctx, 'removed', { title: target.title }))
        }

        return ctx.reply(i18n.t(ctx, 'usage'))
      })

      /** 检查一个订阅源，把新内容推送给订阅的聊天 */
      const check = async (feed: Tables['rss_feeds']) => {
        let loaded: Awaited<ReturnType<typeof load>>
        try {
          loaded = await load(feed.url, { etag: feed.etag, lastModified: feed.last_modified })
        } catch (err) {
          const errors = feed.error_count + 1
          // 连续失败时逐渐拉长间隔，最长 16 倍
          await db
            .updateTable('rss_feeds')
            .set({
              error_count: errors,
              last_error: truncate(errorMessage(err), 200),
              next_check: now() + interval * Math.min(2 ** errors, 16),
            })
            .where('bot_id', '=', botId)
            .where('url', '=', feed.url)
            .execute()
          logger.debug(`抓取 ${feed.url} 失败`, err)
          return
        }

        const update = { next_check: now() + interval, error_count: 0, last_error: null }
        if (!loaded) {
          await db
            .updateTable('rss_feeds')
            .set(update)
            .where('bot_id', '=', botId)
            .where('url', '=', feed.url)
            .execute()
          return
        }

        const seen = new Set(JSON.parse(feed.seen) as string[])
        const fresh = loaded.feed.items
          .filter((i) => !seen.has(i.id))
          .slice(0, MAX_NEW_ITEMS)
          .reverse()
        const ids = loaded.feed.items.map((i) => i.id)
        const nextSeen = [...new Set([...ids, ...seen])].slice(0, MAX_SEEN)
        const title = loaded.feed.title || feed.title
        // 先记下已推送，再发送：宁可漏推一条，也不重复推送
        await db
          .updateTable('rss_feeds')
          .set({
            ...update,
            title,
            seen: JSON.stringify(nextSeen),
            etag: loaded.etag,
            last_modified: loaded.lastModified,
          })
          .where('bot_id', '=', botId)
          .where('url', '=', feed.url)
          .execute()
        if (fresh.length === 0) return

        const chats = await db
          .selectFrom('rss_subscriptions')
          .select('chat_id')
          .where('bot_id', '=', botId)
          .where('url', '=', feed.url)
          .execute()
        for (const { chat_id } of chats) {
          if (!(await isEnabled(chat_id))) continue
          for (const item of fresh) {
            try {
              await send.message(chat_id, formatItem(title, item), { parse_mode: 'HTML' })
            } catch (err) {
              if (err instanceof GrammyError && err.error_code === 403) {
                logger.info(`Bot 已无法在聊天 ${chat_id} 发言，取消它的订阅 ${feed.url}`)
                await unsubscribe(chat_id, feed.url)
                break
              }
              logger.warn(`推送 ${feed.url} 到聊天 ${chat_id} 失败`, err)
            }
          }
        }
      }

      let polling = false
      schedule.cron('* * * * *', async () => {
        if (polling) return
        polling = true
        try {
          const due = await db
            .selectFrom('rss_feeds')
            .selectAll()
            .where('bot_id', '=', botId)
            .where('next_check', '<=', now())
            .orderBy('next_check')
            .limit(FEEDS_PER_TICK)
            .execute()
          for (const feed of due) await check(feed)
        } finally {
          polling = false
        }
      })
    },
  })
}

export default createRssPlugin()
