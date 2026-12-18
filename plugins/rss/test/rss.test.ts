import type { FetchedText } from '@meijiji/sdk'
import { createTestBot, type TestBot } from '@meijiji/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { createRssPlugin, parseFeed } from '../src'

const MINUTE = 60_000
const FEED_URL = 'https://example.com/feed.xml'

const rss = (items: Array<[id: string, title: string]>) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>Example &amp; Co</title>${items
    .map(
      ([id, title]) =>
        `<item><title>${title}</title><link>https://example.com/${id}</link><guid>${id}</guid></item>`,
    )
    .join('')}</channel></rss>`

/** 假的抓取函数：返回 feeds 里当前的内容，记录请求头 */
const fakeWeb = () => {
  const feeds = new Map<string, { status?: number; body: string; etag?: string }>()
  const requests: Array<{ url: string; headers: Record<string, string> }> = []
  const fetch = async (url: string, headers: Record<string, string>): Promise<FetchedText> => {
    requests.push({ url, headers })
    const feed = feeds.get(url)
    if (!feed) return { status: 404, headers: new Headers(), url, text: 'not found' }
    if (feed.etag && headers['if-none-match'] === feed.etag)
      return { status: 304, headers: new Headers(), url, text: '' }
    const h = new Headers(feed.etag ? { etag: feed.etag } : {})
    return { status: feed.status ?? 200, headers: h, url, text: feed.body }
  }
  return { feeds, requests, fetch }
}

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

const setup = async () => {
  const web = fakeWeb()
  t = await createTestBot({ plugins: [createRssPlugin({ fetch: web.fetch, intervalMinutes: 15 })] })
  const group = t.group()
  const admin = t.user()
  t.setMember(group.id, admin.id, 'administrator')
  return { web, group, admin }
}

describe('rss 插件', () => {
  it('订阅后只推送新内容，旧内容不推送', async () => {
    const { web, group, admin } = await setup()
    web.feeds.set(FEED_URL, {
      body: rss([
        ['2', 'Second'],
        ['1', 'First'],
      ]),
    })
    await t.message(group, admin, `/rss add ${FEED_URL}`)
    expect(t.lastText()).toBe(
      '✅ 已订阅 <b>Example &amp; Co</b>（目前 2 条内容），之后有新内容会推送到这里。',
    )

    web.feeds.set(FEED_URL, {
      body: rss([
        ['4', 'Fourth &lt;&amp;&gt;'],
        ['3', 'Third'],
        ['2', 'Second'],
        ['1', 'First'],
      ]),
    })
    t.clearCalls()
    await t.advance(14 * MINUTE)
    expect(t.callsOf('sendMessage')).toHaveLength(0)
    await t.advance(MINUTE)
    // 按时间顺序推送：旧的在前
    expect(t.sentTexts()).toEqual([
      '<b>Example &amp; Co</b>\n<a href="https://example.com/3">Third</a>',
      '<b>Example &amp; Co</b>\n<a href="https://example.com/4">Fourth &lt;&amp;&gt;</a>',
    ])

    t.clearCalls()
    await t.advance(15 * MINUTE)
    expect(t.callsOf('sendMessage')).toHaveLength(0)
  })

  it('用 ETag 避免重复下载，抓取失败时记录并逐渐拉长间隔', async () => {
    const { web, group, admin } = await setup()
    web.feeds.set(FEED_URL, { body: rss([['1', 'First']]), etag: '"v1"' })
    await t.message(group, admin, `/rss add ${FEED_URL}`)
    await t.advance(15 * MINUTE)
    expect(web.requests.at(-1)?.headers['if-none-match']).toBe('"v1"')

    web.feeds.set(FEED_URL, { status: 500, body: 'oops' })
    for (const wait of [15, 30, 60]) await t.advance(wait * MINUTE)
    const before = web.requests.length
    await t.advance(60 * MINUTE)
    expect(web.requests.length).toBe(before) // 第 3 次失败后间隔变成 16 倍（4 小时）
    await t.message(group, admin, '/rss list')
    expect(t.lastText()).toContain('⚠️ 最近抓取失败：HTTP 500')
  })

  it('多个群订阅同一个源只抓一次；取消订阅、停用插件', async () => {
    const { web, group, admin } = await setup()
    const other = t.group()
    t.setMember(other.id, admin.id, 'administrator')
    web.feeds.set(FEED_URL, { body: rss([['1', 'First']]) })
    await t.message(group, admin, `/rss add ${FEED_URL}`)
    await t.message(other, admin, `/rss add ${FEED_URL}`)
    await t.message(other, admin, `/rss add ${FEED_URL}`)
    expect(t.lastText()).toBe('本聊天已经订阅过这个源了。')

    web.feeds.set(FEED_URL, {
      body: rss([
        ['2', 'Second'],
        ['1', 'First'],
      ]),
    })
    t.clearCalls()
    const fetchesBefore = web.requests.length
    await t.advance(15 * MINUTE)
    expect(web.requests.length).toBe(fetchesBefore + 1)
    expect(
      t
        .callsOf('sendMessage')
        .map((c) => c.payload.chat_id)
        .sort(),
    ).toEqual([group.id, other.id].sort())

    await t.message(other, admin, '/rss del 1')
    expect(t.lastText()).toBe('已取消订阅 Example & Co。')
    await t.message(group, admin, '/disable rss')
    web.feeds.set(FEED_URL, {
      body: rss([
        ['3', 'Third'],
        ['2', 'Second'],
      ]),
    })
    t.clearCalls()
    await t.advance(15 * MINUTE)
    expect(t.callsOf('sendMessage')).toHaveLength(0)
  })

  it('无效网址和抓取失败时给出提示', async () => {
    const { web, group, admin } = await setup()
    await t.message(group, admin, '/rss add ftp://x')
    expect(t.lastText()).toBe('请提供 http 或 https 开头的网址。')
    await t.message(group, admin, '/rss add https://example.com/missing')
    expect(t.lastText()).toBe('❌ 订阅失败：HTTP 404')
    web.feeds.set(FEED_URL, { body: '<html>not a feed</html>' })
    await t.message(group, admin, `/rss add ${FEED_URL}`)
    expect(t.lastText()).toBe('❌ 订阅失败：不是 RSS 或 Atom 格式')
    await t.message(group, t.user(), `/rss add ${FEED_URL}`)
    expect(t.lastText()).toContain('权限')
  })
})

describe('parseFeed', () => {
  it('解析 Atom 和 RSS 1.0', () => {
    const atom = parseFeed(
      `<feed xmlns="http://www.w3.org/2005/Atom"><title type="html">&lt;b&gt;Blog&lt;/b&gt;</title>
        <entry><title>Post &#169;</title><id>tag:1</id><link rel="self" href="https://b/self"/><link href="https://b/1"/></entry></feed>`,
    )
    expect(atom).toEqual({ title: 'Blog', items: [{ id: 'tag:1', title: 'Post ©', link: 'https://b/1' }] })

    const rdf = parseFeed(
      `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><channel><title>R</title></channel>
        <item><title><![CDATA[A <i>b</i>]]></title><link>https://r/1</link></item></rdf:RDF>`,
    )
    expect(rdf).toEqual({ title: 'R', items: [{ id: 'https://r/1', title: 'A b', link: 'https://r/1' }] })

    const evil = parseFeed(
      '<rss><channel><item><title>x</title><link>javascript:alert(1)</link><guid>g</guid></item></channel></rss>',
    )
    expect(evil.items).toEqual([{ id: 'g', title: 'x', link: undefined }])
  })
})
