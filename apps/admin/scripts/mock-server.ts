/**
 * 不连 Telegram 就能预览和开发后台：用测试工具模拟一个 Bot 和几个群，在本地提供后台接口和页面。
 *
 *   pnpm mock:admin            # 接口和构建好的页面：http://localhost:8787/admin/
 *   pnpm dev:admin             # 另开一个终端，带热更新的页面：http://localhost:5173/admin/
 *
 * 打开 /mock/login/boss（超管）或 /mock/login/alice（只管理一个群）直接登录。
 */
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLogger, HttpServer } from '@meijiji/core'
import { createTestBot } from '@meijiji/testing'
import { plugins } from '../../server/src/plugins'

const port = Number(process.env.PORT ?? 8787)
const here = dirname(fileURLToPath(import.meta.url))

/** 插件市场的示例搜索结果 */
async function mockMarket(url: string): Promise<Response> {
  const q = (new URL(url).searchParams.get('text') ?? '').replace('keywords:meijiji-plugin', '').trim()
  const samples = [
    {
      name: 'meijiji-plugin-weather',
      version: '1.2.0',
      description: '天气预报：/weather 城市',
      publisher: 'alice',
    },
    {
      name: 'meijiji-plugin-rss-demo',
      version: '0.1.0',
      description: '示例：已经安装的插件',
      publisher: 'bob',
    },
    {
      name: '@demo/meijiji-plugin-quiz',
      version: '0.3.1',
      description: '群内答题游戏，积分排行',
      publisher: 'carol',
    },
  ]
    .filter((p) => !q || p.name.includes(q) || p.description.includes(q))
    .map((p) => ({
      package: {
        ...p,
        keywords: ['meijiji-plugin'],
        date: '2026-12-01T00:00:00.000Z',
        publisher: { username: p.publisher },
        links: { npm: `https://www.npmjs.com/package/${p.name}` },
      },
    }))
  return Response.json({ total: samples.length, objects: samples })
}

const t = await createTestBot({
  plugins,
  superusers: [1],
  publicUrl: `http://localhost:${port}`,
  admin: {
    staticDir: resolve(here, '../dist'),
    // 插件市场用离线的示例数据，不访问 npm
    market: { packages: { rss: { name: 'meijiji-plugin-rss-demo', version: '0.1.0' } }, fetch: mockMarket },
  },
  ai: {
    name: 'mock',
    model: 'mock-model',
    chat: async () => ({ text: '这是模拟的回复', model: 'mock-model' }),
  },
})

const boss = t.user({ id: 1, first_name: '超管' })
const alice = t.user({ id: 2, first_name: 'Alice' })
const groups = [
  t.group({ title: '技术交流群', username: 'tech_chat' }),
  t.group({ title: '产品反馈' }),
  t.group({ title: 'Open Source Community', username: 'oss_community' }),
]
t.setMember(groups[0]?.id ?? 0, alice.id, 'administrator')
for (const group of groups) await t.message(group, t.user(), '大家好')

// 示例数据：第一个群里的笔记、关键词回复、警告和群管操作，用来预览“数据”和“操作日志”页面
const tech = groups[0]
if (tech) {
  t.setMember(tech.id, boss.id, 'creator')
  await t.message(tech, boss, '/save rules 1. 友善交流\n2. 不发广告\n3. 提问前先搜索')
  await t.message(tech, boss, '/save faq 常见问题见 https://example.com/faq')
  await t.message(tech, boss, '/filter 早上好 早！今天也要加油')
  await t.message(
    tech,
    boss,
    '/filter 文档 文档地址：https://example.com/docs\n[打开文档](https://example.com/docs) [常见问题](https://example.com/faq)',
  )
  const names = ['小明', 'Bob', '张三', 'Carol']
  for (const [i, name] of names.entries()) {
    const member = t.user({ first_name: name })
    const msg = await t.message(tech, member, '买币加我')
    await t.advance(60_000)
    await t.reply(tech, boss, `/warn 发广告 #${i + 1}`, msg)
    if (i === 3) await t.reply(tech, boss, '/ban 1d 屡教不改', msg)
  }
}

// 示例套餐：开启 SaaS 模式，技术交流群开通了专业版，产品反馈用免费版（Alice 是群主，可以试用和申请）
await t.platform.saas.setPlans([
  {
    id: 'free',
    name: '免费版',
    description: '基础的欢迎语和关键词回复',
    price: '',
    days: 30,
    plugins: ['welcome', 'filters'],
  },
  {
    id: 'basic',
    name: '基础版',
    description: '常用的群管功能',
    price: '¥10/月',
    days: 30,
    plugins: ['welcome', 'filters', 'notes', 'admin', 'checkin'],
  },
  {
    id: 'pro',
    name: '专业版',
    description: '全部功能，包括以后新增的插件',
    price: '¥30/月',
    days: 30,
    plugins: 'all',
  },
])
await t.platform.saas.updateSettings({
  enabled: true,
  freePlan: 'free',
  trialPlan: 'pro',
  trialDays: 7,
  contact: '私聊 @example_admin 付款后开通',
})
if (tech) await t.platform.saas.grant(t.instance.id, tech.id, 'pro', 30, { id: boss.id, name: '超管' })
const feedback = groups[1]
if (feedback) {
  t.setMember(feedback.id, alice.id, 'creator')
  await t.message(feedback, alice, '/admin')
}

// 登录：生成一次性链接并跳转
const users = { boss, alice }
t.platform.http.add(
  'GET',
  '/mock/login/:who',
  async (req, params) => {
    const user = users[params.who as keyof typeof users]
    if (!user) return new Response('unknown user', { status: 404 })
    await t.message(t.privateChat(user), user, '/admin')
    const token = /token=([\w-]+)/.exec(t.lastText() ?? '')?.[1]
    // 从 Vite 开发服务器打开时跳回开发服务器
    const back = new URL(req.url).searchParams.get('to') ?? `http://localhost:${port}`
    return new Response(null, { status: 302, headers: { location: `${back}/admin/#/login?token=${token}` } })
  },
  'mock',
)

const server = new HttpServer(t.platform.http, createLogger({ level: 'warn' }))
await server.listen(port, '127.0.0.1')
console.log(`后台模拟服务已启动：http://localhost:${port}/admin/`)
console.log(`  超管登录：      http://localhost:${port}/mock/login/boss`)
console.log(`  群管理员登录：  http://localhost:${port}/mock/login/alice`)
console.log(`  配合 pnpm dev:admin 时：http://localhost:${port}/mock/login/boss?to=http://localhost:5173`)
