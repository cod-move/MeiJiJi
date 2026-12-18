import { createHash, createHmac } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SiteSettings } from '@meijiji/core'
import {
  DataViewError,
  definePlugin,
  isEmptyRich,
  MODERATION_EVENT,
  type ModerationEvent,
  paginate,
  type RichMessage,
  richMessage,
  z,
} from '@meijiji/sdk'
import type { User } from 'grammy/types'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestBot, TEST_BOT_INFO, type TestBot, type TestBotOptions } from '../src'

const demo = definePlugin({
  id: 'demo',
  name: '演示',
  version: '1.0.0',
  description: '测试用插件',
  scope: ['group', 'supergroup'],
  config: z.object({
    greeting: z.string().max(20).default('hi').describe('问候语'),
    limit: z.number().int().min(1).max(10).default(3),
    mode: z.enum(['a', 'b']).default('a'),
  }),
  setup() {},
})
const privateOnly = definePlugin({ id: 'dm-only', version: '1.0.0', scope: ['private'], setup() {} })

const BOSS = 1

/** 读取接口返回的 JSON（测试里按需断言字段） */
// biome-ignore lint/suspicious/noExplicitAny: 同上
const body = (res: Response): Promise<any> => res.json()

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

const start = (options: Partial<TestBotOptions> = {}) =>
  createTestBot({ plugins: [demo, privateOnly], superusers: [BOSS], admin: true, ...options })

/** 私聊 /admin 拿到登录链接里的令牌 */
const loginToken = async (user: User) => {
  await t.message(t.privateChat(user), user, '/admin')
  const token = /token=([\w-]+)/.exec(t.lastText() ?? '')?.[1]
  expect(token).toBeTruthy()
  return token as string
}

/** 登录并返回 Cookie */
const login = async (user: User) => {
  const res = await t.request('POST', '/admin/api/login/token', { body: { token: await loginToken(user) } })
  expect(res.status).toBe(200)
  return (res.headers.get('set-cookie') ?? '').split(';')[0] as string
}

const api = async (cookie: string, method: string, path: string, payload?: object) => {
  const res = await t.request(method, `/admin/api${path}`, { body: payload, headers: { cookie } })
  return { status: res.status, data: await body(res) }
}

describe('登录', () => {
  it('私聊 /admin 拿一次性链接登录；令牌只能用一次、5 分钟过期；可以退出', async () => {
    t = await start()
    const boss = t.user({ id: BOSS, first_name: 'Boss' })
    const token = await loginToken(boss)
    expect(t.lastText()).toContain('https://bot.example.com/admin/#/login?token=')
    expect(t.lastCall('sendMessage')?.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toContain(
      '/admin/#/login',
    )

    const res = await t.request('POST', '/admin/api/login/token', { body: { token } })
    const cookie = res.headers.get('set-cookie') ?? ''
    expect(cookie).toMatch(
      /^tgp_admin=[\w-]+; Path=\/admin; Max-Age=604800; HttpOnly; SameSite=Strict; Secure$/,
    )
    expect((await t.request('POST', '/admin/api/login/token', { body: { token } })).status).toBe(400)

    const session = cookie.split(';')[0] as string
    expect((await api(session, 'GET', '/session')).data.user).toEqual({
      id: BOSS,
      name: 'Boss',
      superuser: true,
    })

    const late = await loginToken(boss)
    await t.advance(5 * 60_000 + 1)
    expect((await t.request('POST', '/admin/api/login/token', { body: { token: late } })).status).toBe(400)

    await api(session, 'POST', '/logout', {})
    expect((await api(session, 'GET', '/session')).data.user).toBeNull()
    expect((await api(session, 'GET', '/bots')).status).toBe(401)
  })

  it('群里 /admin 引导到私聊，/start admin 发登录链接', async () => {
    t = await start()
    const group = t.group()
    const user = t.user()
    await t.message(group, user, '/admin')
    expect(t.lastCall('sendMessage')?.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe(
      'https://t.me/test_bot?start=admin',
    )
    await t.message(t.privateChat(user), user, '/start admin')
    expect(t.lastText()).toContain('/admin/#/login?token=')
  })

  it('Telegram 登录按钮：校验签名，过期和重放都拒绝', async () => {
    t = await start()
    const session = await t.request('GET', '/admin/api/session')
    expect((await body(session)).login).toEqual({
      widget: { botId: TEST_BOT_INFO.id, username: 'test_bot' },
      bots: ['test_bot'],
    })

    const sign = (data: Record<string, string | number>) => {
      const check = Object.keys(data)
        .sort()
        .map((k) => `${k}=${data[k]}`)
        .join('\n')
      const secret = createHash('sha256').update(`${TEST_BOT_INFO.id}:TEST`).digest()
      return { ...data, hash: createHmac('sha256', secret).update(check).digest('hex') }
    }
    const now = Math.floor(t.time / 1000)
    const data = sign({ id: 42, first_name: 'Ann', username: 'ann', auth_date: now })
    const ok = await t.request('POST', '/admin/api/login/widget', { body: data })
    expect(ok.status).toBe(200)
    expect((await body(ok)).user).toEqual({ id: 42, name: 'Ann', superuser: false })
    // 同一份数据不能再用
    expect((await t.request('POST', '/admin/api/login/widget', { body: data })).status).toBe(400)
    // 篡改
    const forged = { ...sign({ id: 43, first_name: 'X', auth_date: now }), id: BOSS }
    expect((await t.request('POST', '/admin/api/login/widget', { body: forged })).status).toBe(400)
    // 太旧
    const old = sign({ id: 44, first_name: 'Y', auth_date: now - 2 * 60 * 60 })
    expect((await t.request('POST', '/admin/api/login/widget', { body: old })).status).toBe(400)
  })

  it('可以关闭登录按钮', async () => {
    t = await start({ admin: { loginWidget: false } })
    expect((await body(await t.request('GET', '/admin/api/session'))).login.widget).toBeNull()
    expect((await t.request('POST', '/admin/api/login/widget', { body: {} })).status).toBe(404)
  })

  it('防跨站请求：修改类请求必须是 JSON，Origin 必须是自己', async () => {
    t = await start()
    const res = await t.request('POST', '/admin/api/login/token', {
      body: 'token=x',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    })
    expect(res.status).toBe(415)
    const evil = await t.request('POST', '/admin/api/login/token', {
      body: { token: 'x' },
      headers: { origin: 'https://evil.example' },
    })
    expect(evil.status).toBe(403)
    const same = await t.request('POST', '/admin/api/login/token', {
      body: { token: 'x' },
      headers: { origin: 'https://bot.example.com' },
    })
    expect(same.status).toBe(400)
  })
})

describe('权限', () => {
  it('群管理员只能看到、管理自己的群', async () => {
    t = await start()
    const admin = t.user({ first_name: 'Admin' })
    const member = t.user()
    const mine = t.group({ title: 'Mine' })
    const other = t.group({ title: 'Other' })
    t.setMember(mine.id, admin.id, 'administrator')
    // Bot 第一次在群里收到消息时记录群，并在后台拉取管理员名单
    await t.message(mine, member, 'hello')
    await t.message(other, member, 'hello')
    expect(t.callsOf('getChatAdministrators')).toHaveLength(2)

    const cookie = await login(admin)
    const { data } = await api(cookie, 'GET', `/bots/${t.instance.id}/chats`)
    expect(data.chats.map((c: { title: string }) => c.title)).toEqual(['Mine'])

    const base = `/bots/${t.instance.id}/scopes`
    const plugins = await api(cookie, 'GET', `${base}/${mine.id}/plugins`)
    expect(plugins.data.plugins).toEqual([
      expect.objectContaining({ id: 'demo', name: '演示', enabled: true, inScope: true, configurable: true }),
      expect.objectContaining({ id: 'dm-only', inScope: false, configurable: false }),
    ])
    expect((await api(cookie, 'GET', `${base}/${other.id}/plugins`)).status).toBe(403)
    expect((await api(cookie, 'GET', `${base}/global/plugins`)).status).toBe(403)
    expect((await api(cookie, 'GET', `/bots/${t.instance.id}/overview`)).status).toBe(403)
    expect((await api(cookie, 'GET', `${base}/123/plugins`)).status).toBe(404)

    // 停用插件
    const off = await api(cookie, 'PUT', `${base}/${mine.id}/plugins/demo/enabled`, { enabled: false })
    expect(off.data).toEqual({ ok: true, enabled: false })
    await t.message(mine, admin, '/plugins')
    expect(t.lastText()).toContain('⛔ demo')
    expect(
      (await api(cookie, 'PUT', `${base}/${mine.id}/plugins/dm-only/enabled`, { enabled: true })).status,
    ).toBe(400)

    // 被撤掉管理员后（角色缓存 5 分钟）就看不到了
    t.setMember(mine.id, admin.id, 'member')
    await t.advance(5 * 60_000 + 1)
    expect((await api(cookie, 'GET', `/bots/${t.instance.id}/chats`)).data.chats).toEqual([])
    expect((await api(cookie, 'GET', `${base}/${mine.id}/plugins`)).status).toBe(403)
  })

  it('群管理员在群里发 /admin 也会被记录；Bot 离开群后记录删除', async () => {
    t = await start()
    const admin = t.user()
    const group = t.group({ title: 'G' })
    await t.message(group, t.user(), 'hi')
    t.setMember(group.id, admin.id, 'administrator')
    await t.message(group, admin, '/admin')
    const cookie = await login(admin)
    expect((await api(cookie, 'GET', `/bots/${t.instance.id}/chats`)).data.chats).toHaveLength(1)

    await t.receive({
      my_chat_member: {
        chat: group,
        from: admin,
        date: 0,
        old_chat_member: { status: 'member', user: TEST_BOT_INFO },
        new_chat_member: { status: 'left', user: TEST_BOT_INFO },
      },
    })
    expect((await api(cookie, 'GET', `/bots/${t.instance.id}/chats`)).data.chats).toEqual([])
  })

  it('超管看到所有群，可以改全局配置；配置校验、恢复默认', async () => {
    t = await start()
    const boss = t.user({ id: BOSS })
    const group = t.group({ title: 'G' })
    await t.message(group, t.user(), 'hi')
    const cookie = await login(boss)
    const bot = t.instance.id
    expect((await api(cookie, 'GET', `/bots/${bot}/chats`)).data.chats).toHaveLength(1)
    const overview = await api(cookie, 'GET', `/bots/${bot}/overview`)
    expect(overview.data).toMatchObject({ mode: 'polling', chats: 1, ai: { available: false } })

    const globalCfg = `/bots/${bot}/scopes/global/plugins/demo/config`
    const view = await api(cookie, 'GET', globalCfg)
    expect(view.data.fields[0]).toEqual(
      expect.objectContaining({ key: 'greeting', type: 'string', description: '问候语', maxLength: 20 }),
    )
    expect(view.data.fields[1]).toEqual(
      expect.objectContaining({ key: 'limit', type: 'integer', minimum: 1, maximum: 10 }),
    )
    expect(view.data.fields[2]).toEqual(expect.objectContaining({ key: 'mode', enum: ['a', 'b'] }))
    await api(cookie, 'PATCH', globalCfg, { set: { greeting: 'hello' } })

    const chatCfg = `/bots/${bot}/scopes/${group.id}/plugins/demo/config`
    let res = await api(cookie, 'PATCH', chatCfg, { set: { limit: 5, mode: 'b' } })
    expect(res.data).toMatchObject({
      values: { greeting: 'hello', limit: 5, mode: 'b' },
      overridden: ['limit', 'mode'],
      inherited: { greeting: 'hello', limit: 3, mode: 'a' },
    })

    res = await api(cookie, 'PATCH', chatCfg, { set: { limit: 99 } })
    expect(res.status).toBe(400)
    expect(res.data).toMatchObject({ error: 'invalid_config', issues: [{ path: ['limit'] }] })
    expect((await api(cookie, 'PATCH', chatCfg, { set: { nope: 1 } })).status).toBe(400)

    res = await api(cookie, 'PATCH', chatCfg, { unset: ['limit'] })
    expect(res.data).toMatchObject({ values: { limit: 3, mode: 'b' }, overridden: ['mode'] })
  })

  it('未知接口返回 JSON 404', async () => {
    t = await start()
    const res = await t.request('GET', '/admin/api/nope')
    expect(res.status).toBe(404)
    expect(await body(res)).toEqual({ ok: false, error: 'not_found' })
  })
})

describe('后台页面', () => {
  it('提供静态文件，阻止目录穿越，没有构建时给出提示', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tgp-admin-'))
    mkdirSync(join(dir, 'assets'))
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>admin</title>')
    writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)')
    t = await start({ admin: { staticDir: dir } })

    const redirect = await t.request('GET', '/admin')
    expect(redirect.status).toBe(301)
    expect(redirect.headers.get('location')).toBe('/admin/')

    const index = await t.request('GET', '/admin/')
    expect(await index.text()).toContain('<title>admin</title>')
    expect(index.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(index.headers.get('cache-control')).toBe('no-cache')

    const js = await t.request('GET', '/admin/assets/app.js')
    expect(js.headers.get('content-type')).toContain('javascript')
    expect(js.headers.get('cache-control')).toContain('immutable')

    expect((await t.request('GET', '/admin/assets/missing.js')).status).toBe(404)
    expect((await t.request('GET', '/admin/%2e%2e/secret')).status).toBe(404)
    expect((await t.request('GET', '/admin/..%5Csecret')).status).toBe(404)
    expect(await (await t.request('GET', '/admin/chats/1')).text()).toContain('<title>admin</title>')
    await t.dispose()

    t = await start()
    expect((await t.request('GET', '/admin/')).status).toBe(503)
  })
})

describe('插件页面', () => {
  it('超管查看已安装插件、搜索 npm（结果缓存，registry 出错返回 502）；群管不能访问', async () => {
    const requests: string[] = []
    let fail = false
    const fakeFetch = async (url: string) => {
      requests.push(url)
      if (fail) return new Response('oops', { status: 500 })
      return Response.json({
        total: 2,
        objects: [
          {
            package: {
              name: 'meijiji-plugin-weather',
              version: '1.2.0',
              description: '天气',
              keywords: ['meijiji-plugin'],
            },
          },
          {
            package: { name: 'meijiji-plugin-demo', version: '0.1.0', links: { npm: 'https://npmjs.com/x' } },
          },
          { package: { name: 'Bad Name!' } },
        ],
      })
    }
    t = await start({
      admin: {
        market: {
          packages: { demo: { name: 'meijiji-plugin-demo', version: '1.0.0' } },
          fetch: fakeFetch as never,
        },
      },
    })
    const cookie = await login(t.user({ id: BOSS }))

    const list = await api(cookie, 'GET', '/plugins')
    expect(list.status).toBe(200)
    expect(list.data.search).toBe(true)
    expect(list.data.plugins).toContainEqual(
      expect.objectContaining({
        id: 'demo',
        name: '演示',
        package: 'meijiji-plugin-demo',
        scope: ['group', 'supergroup'],
      }),
    )
    expect(list.data.plugins).toContainEqual(expect.objectContaining({ id: 'dm-only', package: null }))

    const found = await api(cookie, 'GET', '/market?q=%E5%A4%A9%E6%B0%94')
    expect(found.status).toBe(200)
    expect(found.data.total).toBe(2)
    expect(found.data.items.map((i: { name: string; installed: boolean }) => [i.name, i.installed])).toEqual([
      ['meijiji-plugin-weather', false],
      ['meijiji-plugin-demo', true],
    ])
    const url = new URL(requests[0] as string)
    expect(url.origin + url.pathname).toBe('https://registry.npmjs.org/-/v1/search')
    expect(url.searchParams.get('text')).toBe('keywords:meijiji-plugin 天气')

    // 相同查询走缓存
    await api(cookie, 'GET', '/market?q=%E5%A4%A9%E6%B0%94')
    expect(requests).toHaveLength(1)

    fail = true
    const failed = await api(cookie, 'GET', '/market?q=other')
    expect(failed).toEqual({ status: 502, data: { ok: false, error: 'market_unavailable' } })

    // 群管理员不能访问
    const group = t.group()
    const alice = t.user()
    t.setMember(group.id, alice.id, 'administrator')
    await t.message(group, alice, '/admin')
    const aliceCookie = await login(alice)
    expect((await api(aliceCookie, 'GET', '/plugins')).status).toBe(403)
    expect((await api(aliceCookie, 'GET', '/market')).status).toBe(403)
  })

  it('可以关闭 npm 搜索', async () => {
    t = await start({ admin: { market: { search: false } } })
    const cookie = await login(t.user({ id: BOSS }))
    expect((await api(cookie, 'GET', '/plugins')).data.search).toBe(false)
    expect((await api(cookie, 'GET', '/market')).data.error).toBe('market_disabled')
  })
})

describe('操作日志和插件数据', () => {
  const items: Record<string, string> = { apple: '苹果', banana: '香蕉', cherry: '樱桃' }
  const store = definePlugin({
    id: 'store',
    version: '1.0.0',
    scope: ['group', 'supergroup'],
    setup({ dataView, events, command }) {
      dataView({
        id: 'items',
        title: '物品',
        columns: [
          { key: 'name', label: '名称' },
          { key: 'cn', label: '中文' },
        ],
        async list(_chatId, options) {
          const all = Object.entries(items).sort(([a], [b]) => a.localeCompare(b))
          const { items: page, total } = paginate(all, options, ([k, v]) => [k, v])
          return { total, items: page.map(([k, v]) => ({ key: k, values: { name: k, cn: v } })) }
        },
        async remove(_chatId, key) {
          if (key === 'locked') throw new DataViewError('这个不能删')
          if (!(key in items)) return false
          delete items[key]
          return true
        },
      })
      dataView({
        id: 'readonly',
        title: '只读',
        columns: [{ key: 'x', label: 'X' }],
        list: async () => ({ items: [], total: 0 }),
      })
      command('fakeban', async (ctx) => {
        for (let i = 0; i < 3; i++) {
          await events.emit(MODERATION_EVENT, {
            action: 'ban',
            chatId: ctx.chat.id,
            target: { id: 100 + i, name: `U${i}` },
            by: { id: ctx.from?.id ?? 0, name: 'Admin' },
            source: 'store',
            reason: '刷广告',
          } satisfies ModerationEvent)
        }
      })
    },
  })

  it('群管理员查看、搜索、删除插件数据；删除和后台操作写进操作日志', async () => {
    t = await createTestBot({ plugins: [demo, store], superusers: [BOSS], admin: true })
    const admin = t.user({ first_name: 'Admin' })
    const group = t.group({ title: 'G' })
    const other = t.group({ title: 'Other' })
    t.setMember(group.id, admin.id, 'administrator')
    await t.message(group, admin, 'hello')
    await t.message(other, admin, 'hello')
    const cookie = await login(admin)
    const base = `/bots/${t.instance.id}/scopes/${group.id}`

    const views = await api(cookie, 'GET', `${base}/data`)
    expect(views.data.chat).toMatchObject({ id: group.id, title: 'G' })
    expect(views.data.views).toEqual([
      {
        plugin: 'store',
        pluginName: 'store',
        id: 'items',
        title: '物品',
        columns: [
          { key: 'name', label: '名称', type: 'text' },
          { key: 'cn', label: '中文', type: 'text' },
        ],
        removable: true,
        removeConfirm: null,
        form: null,
        editable: false,
        createLabel: null,
      },
      expect.objectContaining({ id: 'readonly', removable: false }),
    ])
    expect((await api(cookie, 'GET', `/bots/${t.instance.id}/scopes/${other.id}/data`)).status).toBe(403)
    expect((await api(cookie, 'GET', `/bots/${t.instance.id}/scopes/global/data`)).status).toBe(403)

    const page = await api(cookie, 'GET', `${base}/data/store/items?offset=1&limit=1`)
    expect(page.data).toEqual({
      items: [{ key: 'banana', values: { name: 'banana', cn: '香蕉' } }],
      total: 3,
      offset: 1,
      limit: 1,
    })
    const search = await api(cookie, 'GET', `${base}/data/store/items?q=${encodeURIComponent('樱')}`)
    expect(search.data.items.map((i: { key: string }) => i.key)).toEqual(['cherry'])
    expect((await api(cookie, 'GET', `${base}/data/store/nope`)).status).toBe(404)

    const removed = await api(cookie, 'POST', `${base}/data/store/items/remove`, { key: 'banana' })
    expect(removed.data).toEqual({ ok: true, removed: true })
    expect(
      (await api(cookie, 'POST', `${base}/data/store/items/remove`, { key: 'banana' })).data.removed,
    ).toBe(false)
    const refused = await api(cookie, 'POST', `${base}/data/store/items/remove`, { key: 'locked' })
    expect(refused).toEqual({
      status: 400,
      data: { ok: false, error: 'plugin_refused', message: '这个不能删' },
    })
    expect((await api(cookie, 'POST', `${base}/data/store/readonly/remove`, { key: 'x' })).status).toBe(405)

    await api(cookie, 'PUT', `${base}/plugins/demo/enabled`, { enabled: false })
    await api(cookie, 'PATCH', `${base}/plugins/demo/config`, { set: { greeting: 'yo' } })
    await t.message(group, admin, '/fakeban')

    const log = await api(cookie, 'GET', `${base}/audit`)
    expect(log.data.enabled).toBe(true)
    expect(log.data.next).toBeNull()
    expect(log.data.entries.map((e: { action: string }) => e.action)).toEqual([
      'ban',
      'ban',
      'ban',
      'config.update',
      'plugin.disable',
      'data.remove',
    ])
    expect(log.data.entries[5]).toMatchObject({
      source: 'web',
      actor: { id: admin.id, name: 'Admin' },
      detail: { plugin: 'store', view: 'items', key: 'banana' },
    })
    expect(log.data.entries[0]).toMatchObject({ source: 'store', detail: { reason: '刷广告' } })
    const bans = await api(cookie, 'GET', `${base}/audit?action=ban`)
    expect(bans.data.entries).toHaveLength(3)
    expect((await api(cookie, 'GET', `/bots/${t.instance.id}/scopes/${other.id}/audit`)).status).toBe(403)
  })

  it('后台新增和编辑数据：表单校验、插件拒绝、写操作日志', async () => {
    const replies = new Map<string, { reply: RichMessage; count: number }>()
    const editable = definePlugin({
      id: 'editable',
      version: '1.0.0',
      scope: ['group', 'supergroup'],
      setup({ dataView }) {
        dataView({
          id: 'replies',
          title: '回复',
          createLabel: '添加回复',
          columns: [{ key: 'word', label: '词' }],
          list: async () => ({
            total: replies.size,
            items: [...replies.keys()].map((k) => ({ key: k, values: { word: k } })),
          }),
          form: z.object({
            word: z.string().trim().min(1).max(10).default('').describe('词'),
            count: z.number().int().min(1).max(5).default(1),
            reply: richMessage().describe('回复'),
          }),
          async load(_chatId, key) {
            const item = replies.get(key)
            return item && { word: key, ...item }
          },
          async save(_chatId, key, values) {
            if (values.word === 'bad') throw new DataViewError('不能用这个词')
            if (isEmptyRich(values.reply)) throw new DataViewError('请填写回复')
            if (key !== null) replies.delete(key)
            replies.set(values.word, { reply: values.reply, count: values.count })
            return values.word
          },
        })
      },
    })
    t = await createTestBot({ plugins: [editable], superusers: [BOSS], admin: true })
    const admin = t.user({ first_name: 'Admin' })
    const group = t.group({ title: 'G' })
    t.setMember(group.id, admin.id, 'administrator')
    await t.message(group, admin, 'hello')
    const cookie = await login(admin)
    const base = `/bots/${t.instance.id}/scopes/${group.id}/data/editable/replies`

    const views = await api(cookie, 'GET', `/bots/${t.instance.id}/scopes/${group.id}/data`)
    const view = views.data.views[0]
    expect(view).toMatchObject({ editable: true, createLabel: '添加回复', removable: false })
    expect(view.form.map((f: { key: string }) => f.key)).toEqual(['word', 'count', 'reply'])
    expect(view.form[2]).toMatchObject({ widget: 'rich-message', description: '回复' })

    const defaults = await api(cookie, 'GET', `${base}/item`)
    expect(defaults.data.values).toMatchObject({ word: '', count: 1, reply: { text: '', buttons: [] } })

    const invalid = await api(cookie, 'POST', `${base}/save`, {
      key: null,
      values: { word: 'hi', count: 9, reply: { text: 'x', buttons: [[{ text: 'a', url: 'javascript:1' }]] } },
    })
    expect(invalid.status).toBe(400)
    expect(invalid.data.error).toBe('invalid_values')
    expect(invalid.data.issues.map((i: { path: string[] }) => i.path.join('.')).sort()).toEqual([
      'count',
      'reply.buttons.0.0.url',
    ])
    const refused = await api(cookie, 'POST', `${base}/save`, {
      key: null,
      values: { word: 'bad', reply: 'x' },
    })
    expect(refused.data).toMatchObject({ error: 'plugin_refused', message: '不能用这个词' })

    const created = await api(cookie, 'POST', `${base}/save`, {
      key: null,
      values: { word: 'hi', reply: { text: '你好', media: { type: 'photo', file: 'PIC' } } },
    })
    expect(created.data).toEqual({ ok: true, key: 'hi' })
    const item = await api(cookie, 'GET', `${base}/item?key=hi`)
    expect(item.data.values).toMatchObject({
      word: 'hi',
      count: 1,
      reply: { text: '你好', media: { file: 'PIC' } },
    })
    expect((await api(cookie, 'GET', `${base}/item?key=nope`)).status).toBe(404)

    const updated = await api(cookie, 'POST', `${base}/save`, {
      key: 'hi',
      values: { word: 'hello', count: 2, reply: { text: '你好呀' } },
    })
    expect(updated.data.key).toBe('hello')
    expect([...replies.keys()]).toEqual(['hello'])

    const log = await api(cookie, 'GET', `/bots/${t.instance.id}/scopes/${group.id}/audit`)
    expect(
      log.data.entries.map((e: { action: string; detail: { key: string } }) => [e.action, e.detail.key]),
    ).toEqual([
      ['data.update', 'hello'],
      ['data.create', 'hi'],
    ])

    // 别的群的管理员不能改
    const outsider = t.user()
    const cookie2 = await login(outsider)
    expect(
      (await api(cookie2, 'POST', `${base}/save`, { key: null, values: { word: 'x', reply: 'y' } })).status,
    ).toBe(403)
  })

  it('后台上传图片：发到上传者私聊拿 file_id，然后删掉那条消息', async () => {
    t = await start()
    const boss = t.user({ id: BOSS, first_name: 'Boss' })
    const cookie = await login(boss)
    const path = `/bots/${t.instance.id}/media`
    const data = Buffer.from('fake image').toString('base64')
    const res = await api(cookie, 'POST', path, { type: 'photo', data, name: 'a.jpg' })
    expect(res.data).toEqual({
      ok: true,
      media: { type: 'photo', file: expect.stringMatching(/^uploaded-/) },
    })
    expect(t.lastCall('sendPhoto')).toMatchObject({ chat_id: BOSS, disable_notification: true })
    expect(t.lastCall('deleteMessage')).toMatchObject({ chat_id: BOSS })

    expect((await api(cookie, 'POST', path, { type: 'sticker', data })).status).toBe(400)
    expect((await api(cookie, 'POST', path, { type: 'photo', data: '' })).status).toBe(400)
    t.failOn('sendPhoto', 403, 'Forbidden: bot was blocked by the user')
    expect((await api(cookie, 'POST', path, { type: 'photo', data })).data.error).toBe('upload_failed')
    expect((await t.request('POST', `/admin/api${path}`, { body: { type: 'photo', data } })).status).toBe(401)
  })

  it('操作日志翻页不漏掉同一毫秒的记录，超过保留期自动清理', async () => {
    t = await createTestBot({ plugins: [store], superusers: [BOSS], admin: true, auditRetentionDays: 1 })
    const boss = t.user({ id: BOSS, first_name: 'Boss' })
    const group = t.group()
    t.setMember(group.id, boss.id, 'administrator')
    for (let i = 0; i < 20; i++) await t.message(group, boss, '/fakeban')
    const cookie = await login(boss)
    const base = `/bots/${t.instance.id}/scopes/${group.id}`
    const seen: string[] = []
    let cursor: string | null = ''
    while (cursor !== null) {
      const res = await api(cookie, 'GET', `${base}/audit${cursor ? `?cursor=${cursor}` : ''}`)
      seen.push(...res.data.entries.map((e: { id: string }) => e.id))
      cursor = res.data.next
    }
    expect(seen).toHaveLength(60)
    expect(new Set(seen).size).toBe(60)

    await t.advance(25 * 60 * 60_000)
    expect(await t.platform.audit.purge()).toBe(60)
    expect((await api(cookie, 'GET', `${base}/audit`)).data.entries).toEqual([])
  })
})

describe('平台设置', () => {
  it('平台名称：登录前也能读到，只有超管能改，空字符串恢复默认，多个实例共享', async () => {
    t = await start()
    const anonymous = await body(await t.request('GET', '/admin/api/session'))
    expect(anonymous).toMatchObject({ user: null, site: { name: 'MeiJiJi' } })

    const boss = await login(t.user({ id: BOSS, first_name: 'Boss' }))
    const alice = await login(t.user({ first_name: 'Alice' }))

    expect(await api(alice, 'PUT', '/site', { name: '偷改' })).toMatchObject({ status: 403 })
    expect(await api(boss, 'PUT', '/site', { name: 1 })).toMatchObject({
      status: 400,
      data: { error: 'bad_request' },
    })
    expect(await api(boss, 'PUT', '/site', { name: 'x'.repeat(33) })).toMatchObject({
      status: 400,
      data: { error: 'invalid_name', message: '名称最多 32 个字符' },
    })
    expect(await api(boss, 'PUT', '/site', { name: 'a\u0007b' })).toMatchObject({
      status: 400,
      data: { error: 'invalid_name' },
    })

    // 首尾空白去掉，中间连续空白合成一个；按字符计数，emoji 算一个
    expect(await api(boss, 'PUT', '/site', { name: '  美 吉吉\n 机器人  ' })).toEqual({
      status: 200,
      data: { site: { name: '美 吉吉 机器人' } },
    })
    expect((await api(boss, 'PUT', '/site', { name: '🤖'.repeat(32) })).status).toBe(200)
    expect((await api(alice, 'GET', '/session')).data.site).toEqual({ name: '🤖'.repeat(32) })

    // 存在数据库里：连同一个数据库的其他实例也能读到
    expect(await new SiteSettings(t.platform.storage, () => t.time).get()).toEqual({ name: '🤖'.repeat(32) })

    expect(await api(boss, 'PUT', '/site', { name: '   ' })).toEqual({
      status: 200,
      data: { site: { name: 'MeiJiJi' } },
    })
  })
})
