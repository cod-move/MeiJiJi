# 插件开发指南

## 1. 新建插件

用脚手架生成：

```powershell
pnpm create-plugin daily-report --name 日报 --description "每天定时发送群统计"
pnpm install
pnpm test plugins/daily-report
```

它会生成插件模板（带一个示例命令、一个配置项和两个测试），并自动加入 `apps/server` 的依赖和插件清单。
加 `--no-register` 可以只生成文件。生成的插件包含：

```
plugins/my-plugin/
  package.json     name、"keywords": ["meijiji-plugin"]、依赖 @meijiji/sdk
  src/index.ts     export default definePlugin({...})
  test/*.test.ts   用 @meijiji/testing 写测试
```

手动创建也可以：照这个结构新建目录，再把插件加到 `apps/server/package.json` 的依赖和 `apps/server/src/plugins.ts` 的数组里，运行 `pnpm install`。

## 2. 最小插件

```ts
import { definePlugin, z } from '@meijiji/sdk'

export default definePlugin({
  id: 'hello',                 // 小写字母开头，2–32 个字符
  version: '0.1.0',
  description: '打招呼',
  scope: ['group', 'supergroup'], // 不填表示所有聊天类型

  config: z.object({
    greeting: z.string().default('你好').describe('问候语'),
  }),

  setup({ composer, command, config }) {
    command('hello', { description: '打个招呼' }, async (ctx) => {
      const cfg = await config.get(ctx)
      await ctx.reply(`${cfg.greeting}，${ctx.from?.first_name}`)
    })

    composer.on('message:text', async (ctx, next) => {
      if (ctx.message.text === 'ping') return ctx.reply('pong')
      await next() // 不处理的消息交给后面的插件
    })
  },
})
```

## 3. 规则

- **处理链**：插件按 `priority`（大的先）依次处理 update。处理完不调用 `next()`，后面的插件就收不到这条 update；入群、离群这类事件型消息处理完请调用 `next()`。
- **开关**：插件在群里默认启用（`enabledByDefault: false` 可改为默认停用），管理员用 `/enable` `/disable` 控制。停用后插件的所有处理函数和命令都不会被调用。
- **错误隔离**：插件抛出的异常会被记录，不会影响其他插件。
- **配置**：每个字段都必须有 `.default()` 或 `.optional()`，否则启动时报错。用 `.describe()` 写说明，`/config` 会显示出来。生效顺序是：默认值 ← 全局配置 ← 聊天配置。

## 4. setup 能拿到的服务

| 名称 | 用法 |
|---|---|
| `composer` | grammY Composer，所有 grammY 写法都能用 |
| `command(name, { description, role }, handler)` | 注册命令，自动做权限校验并加入 `/help` 和命令菜单。`role`：`user`（默认）/ `admin` / `creator` / `superuser` |
| `config` | `get(ctx)`、`set(chatId, patch)`、`getGlobal()`、`setGlobal(patch)`；`set` 校验失败时抛出 `ConfigValidationError` |
| `kv` | `kv.global` / `kv.chat(id)` / `kv.user(id)`，各有 `get` / `set(key, value, { ttl })` / `delete` / `list({ prefix })`，以及原子操作 `incr(key, { by, ttl })`（计数，返回新值）和 `setIfAbsent(key, value, { ttl })`（不存在时才写入，返回是否写入）。值需要能被 JSON 序列化，数据按插件隔离 |
| `schedule` | `handle(name, fn)` 注册处理函数；`after(ms, name, payload)` / `at(time, name, payload)` 添加持久化延时任务；`cron('0 8 * * *', fn)` 周期任务（按平台时钟运行，测试里拨快时钟就会触发；错过多次只补一次） |
| `events` | `emit(name, payload)` / `on(name, fn)`，同一个 Bot 内插件之间通信 |
| `send` | `send.message(chatId, text)`、`send.enqueue(chatId, api => ...)`：走限流队列，用于主动推送和广播 |
| `api` | 直接调用 Bot API（不排队） |
| `http` | 插件自己的 HTTP 路由，见下面的「HTTP 路由」 |
| `isEnabled(chatId)` | 插件在某个聊天是否启用。定时任务、HTTP 推送等主动发消息前请先检查 |
| `ai` | 大模型对话，见下面的「AI」 |
| `background(async () => ...)` | 在后台执行耗时的任务（调用 AI、抓取网页），不阻塞同一个聊天后面的消息；出错只记日志 |
| `db<表类型>()` | 插件自带的数据表，见「数据库」 |
| `dataView(view)` | 让群管理员在 Web 后台查看和删除插件的数据，见「后台数据」 |
| `i18n` | 多语言文本，见「多语言」 |
| `logger` | 带插件前缀的日志 |
| `now()` | 当前时间（毫秒）。请用它代替 `Date.now()`，测试时由假时钟控制 |

在处理函数里还可以用 `ctx.meijiji.getRole()` / `ctx.meijiji.hasRole('admin')` 判断发送者的角色。

### 常用工具（从 `@meijiji/sdk` 导入）

| 工具 | 作用 |
|---|---|
| `parseTarget(ctx, ctx.match)` | 解析管理命令的目标用户：回复的消息、文字提及或数字 ID |
| `parseDuration('1h30m')` / `takeDuration(text)` / `formatDuration(ms)` | 时长解析和中文格式化 |
| `untilDate(now(), ms)` | 转成 Bot API 的 until_date |
| `MUTED_PERMISSIONS` / `getDefaultPermissions(ctx, chatId)` | 禁言用的权限；解除禁言时恢复成群默认权限 |
| `isChatAdmin(ctx, chatId, userId)` | 目标是否是管理员（管理命令不应作用于管理员） |
| `renderTemplate(text, vars)` / `displayName(user)` | 模板变量替换、用户显示名 |
| `escapeHtml(text)` / `truncate(text, max)` | 转义 HTML（用于 `parse_mode: 'HTML'`）；按字符截断，不会切坏 emoji |
| `toZonedTime(ms, tz)` / `fromZonedTime(time, tz)` / `formatZonedTime(ms, tz)` / `isValidTimeZone(tz)` | 按时区换算时间（处理夏令时） |
| `paginate(items, options, text)` / `DataViewError` | 后台数据视图的分页过滤；拒绝删除时抛出的错误，见「后台数据」 |
| `richMessage(defaults)` / `sendRich(api, chatId, msg, options)` | 图文按钮消息的配置项和发送，见「图文和按钮消息」 |
| `richFromInput(input, replied)` / `commandInput(ctx)` | 把管理员发来的消息（格式、图片、`[文字](网址)` 按钮行）转成图文消息 |
| `fetchPublic(url, options)` | 代用户访问外部网址时用它代替 `fetch`：只允许 http/https，拒绝内网地址，限制超时和响应大小 |

### 约定：管理事件

执行了封禁、禁言、删除等管理操作的插件，应该发出 `MODERATION_EVENT` 事件（类型 `ModerationEvent`），
`logger` 插件会把它记到日志频道。这样新写的管理类插件不需要关心日志怎么发：

```ts
await events.emit(MODERATION_EVENT, {
  action: 'mute', chatId, target: { id, name }, by: null, source: plugin.id, reason: '刷屏', duration: 600_000,
} satisfies ModerationEvent)
```

### 生命周期钩子

在 `definePlugin` 里和 `setup` 并列声明，都可选，参数 `ctx` 与 `setup` 拿到的相同：

| 钩子 | 调用时机 |
|---|---|
| `onInstall(ctx)` | 第一次在某个 Bot 上加载时，可用来初始化数据 |
| `onUpgrade(ctx, fromVersion)` | `version` 变化后第一次加载时，可用来迁移数据 |
| `onStart(ctx)` / `onStop(ctx)` | 平台开始接收消息前 / 停止时 |
| `onEnable(ctx, chatId)` / `onDisable(ctx, chatId)` | 管理员在某个聊天启用 / 停用插件后（状态真的变化才调用） |

`onInstall`、`onUpgrade`、`onStart` 抛出异常会让平台启动失败；`onStop`、`onEnable`、`onDisable` 出错只记日志。
测试里用 `t.instance.runStartHooks()` 触发 `onStart`；给多个 `createTestBot` 传同一个 `storage` 可以模拟重启，测试 `onUpgrade`。

### 多语言

在 `definePlugin` 里声明 `locales`，在处理函数里用 `i18n.t(ctx, key, 变量)` 取文本：

```ts
locales: {
  'zh-CN': { hello: '你好 {name}' },
  en: { hello: 'Hello {name}' },
},
setup({ command, i18n }) {
  command('hello', (ctx) => ctx.reply(i18n.t(ctx, 'hello', { name: ctx.from?.first_name ?? '' })))
},
```

- 语言按这个顺序决定：聊天里用 `/lang` 设置的语言 → 私聊时用户的 Telegram 语言 → 平台默认语言。群里不跟随发言者的语言，因为回复所有人都看得到。
- `en-US` 会匹配到 `en`，`zh-hans` 会匹配到 `zh-CN`。插件没有该语言时用默认语言；某个键在当前语言里缺失时也回退到默认语言；仍找不到时返回键名，并打一次警告。
- 没有 ctx 的地方（如定时任务）用 `await i18n.chatLocale(chatId)` 取聊天语言，再 `i18n.t(locale, key)`。
- 启动时会检查各语言的键是否和第一种语言一致，缺的会打警告。
- 示例见 `plugins/welcome`。

### 数据库

需要排序、统计、关联查询时，用插件自带的数据表（`kv` 只适合按键存取）。数据库是 [Kysely](https://kysely.dev)，同一份代码可以跑在 SQLite 和 PostgreSQL 上：

```ts
import { randomUUID } from 'node:crypto'
import { definePlugin } from '@meijiji/sdk'

interface Tables {
  todo_items: { id: string; bot_id: string; chat_id: number; text: string }
}

export default definePlugin({
  id: 'todo',
  version: '0.1.0',
  migrations: {
    '001_init': {
      async up(db) {
        await db.schema
          .createTable('todo_items')
          .addColumn('id', 'text', (c) => c.primaryKey())
          .addColumn('bot_id', 'text', (c) => c.notNull())
          .addColumn('chat_id', 'bigint', (c) => c.notNull())
          .addColumn('text', 'text', (c) => c.notNull())
          .execute()
      },
    },
  },
  setup({ command, db: getDb, botId }) {
    const db = getDb<Tables>()
    command('todo', async (ctx) => {
      await db
        .insertInto('todo_items')
        .values({ id: randomUUID(), bot_id: botId, chat_id: ctx.chat.id, text: ctx.match })
        .execute()
    })
  },
})
```

- **表名必须以插件前缀开头**：插件 ID 的短横线换成下划线再加下划线，例如 `daily-report` → `daily_report_`。不符合时平台启动失败。
- **迁移**：键是迁移名，按名字排序执行（建议 `001_init`、`002_add_xxx`）。平台启动时只执行还没执行过的；已经发布的迁移不要再改，新增一条即可。
- **跨数据库**：部署时可能用 SQLite，也可能用 PostgreSQL，SQL 要两边都能跑：
  - 不要用自增主键（`autoIncrement`），用自然键（如 `bot_id + chat_id + user_id`）或自己生成的 ID（`randomUUID()`）。
  - 用户 ID、群 ID、毫秒时间戳用 `bigint` 列（群 ID 和毫秒时间戳超出 32 位整数）。
  - 没有布尔类型可用：存 `integer` 的 0 / 1，查询时也写 0 / 1，不要写 `true`。
  - PostgreSQL 的 `like` 区分大小写，SQLite 不区分；需要不区分大小写时两边都先 `lower()`。
  - 多实例部署时多个进程同时读写，"先读再改再写"会互相覆盖：计数用 `update … set n = n + 1` 或 `kv.incr`，"只做一次"用唯一约束或 `kv.setIfAbsent`。
- **多 Bot**：所有 Bot 共用一个数据库，需要区分时在表里存 `bot_id`（`setup` 里的 `botId`）。
- **事务**：`db.transaction().execute(async (trx) => ...)`，事务里只做数据库操作并尽量短。
- 测试工具默认使用内存 SQLite，`db()` 可以直接用；要测试重启后的迁移，给多个 `createTestBot` 传同一个 `new SqliteStorage(文件路径)`。
- 设置环境变量 `MEIJIJI_TEST_DB=pglite` 后，测试改用 PGlite（WASM 版 PostgreSQL，不用安装数据库）运行，用来检查 SQL 在 PostgreSQL 上是否正常。仓库里是 `pnpm test:pg`。
- 完整示例见 `plugins/checkin`。

### AI

```ts
setup({ command, ai, background }) {
  command('summary', async (ctx) => {
    if (!ai.available) return ctx.reply('没有配置 AI')
    // AI 回复可能要几十秒，放到后台，否则这个聊天后面的消息都要排队
    background(async () => {
      try {
        const reply = await ai.chat([{ role: 'user', content: ctx.match }], { system: '用一句话总结' })
        await ctx.reply(reply.text)
      } catch (err) {
        if (err instanceof AiError && err.kind === 'rate_limited') await ctx.reply('太忙了，稍后再试')
        else throw err
      }
    })
  })
}
```

- 接哪个模型由部署者决定（OpenAI 兼容接口或 Claude 原生接口），插件不用关心，也拿不到密钥。
- `messages` 必须以 `user` 开头、`user` 和 `assistant` 交替；系统提示词用 `system` 传。
- 出错时抛出 `AiError`，`kind` 是 `unavailable` / `refused` / `rate_limited` / `auth` / `failed`。
- 测试时给 `createTestBot({ ai: 假的接入 })` 传一个实现了 `AiProvider` 的对象，见 `plugins/ai-chat/test`。

### HTTP 路由

插件可以注册 HTTP 路由，用来接收 Webhook、回调等外部请求。处理函数是标准的 `Request` 进、`Response` 出：

```ts
setup({ http, send }) {
  http.post('/notify/:chatId', async (req, { chatId }) => {
    const { text } = (await req.json()) as { text: string }
    await send.message(Number(chatId), text)
    return Response.json({ ok: true })
  })
  // 拼出完整地址，发给用户去配置；平台没有配置 PUBLIC_URL 时返回 undefined
  const url = http.url('/notify/123')
}
```

- 路由挂在 `/b/<Bot ID>/<插件 ID>/` 下面，插件之间不会冲突；路径参数用 `:name`。
- 平台开启 HTTP 服务（`HTTP_PORT`）后才能从外部访问；请求体最大 1 MiB。处理函数抛错时返回 500 并记日志。
- 路由是公开的，请自己做鉴权，例如把随机生成的密钥放在路径里（见 `plugins/webhook-relay`）。
- 测试时不需要端口：`await t.request('POST', '/b/1000/my-plugin/notify/1', { body: { text: 'hi' } })`。

### 配置界面

配置 Schema 写好后不需要再写任何界面代码：管理员发 `/settings` 会弹出按钮菜单，
布尔值点一下切换，`z.enum` 依次切换选项，其他类型会请管理员回复新值，并按 Schema 校验。
`.describe()` 写的说明会显示在菜单里。

Web 管理后台（`/admin/`）用同一份 Schema 生成表单：布尔值是开关，`z.enum` 是下拉框，数字按
`.min()` / `.max()` 检查范围，`.max()` 超过 120 的字符串用多行文本框，数组和对象用 JSON 编辑。
所以 `.describe()` 请写成管理员看得懂的一句话，范围和长度限制尽量写全。

### 图文和按钮消息

需要让管理员自定义一条消息（欢迎语、自动回复……）时，用 `richMessage()` 做配置项。它保存文字、可选的 HTML 格式、一个媒体（图片、视频、动图或文件）和多行链接按钮。`/settings` 菜单和 Web 后台会自动用图文编辑器，管理员在 Telegram 里也可以直接回复一张带说明的图片。旧版本存的纯文字会自动转换。

```ts
import { definePlugin, richMessage, sendRich } from '@meijiji/sdk'

config: z.object({
  greeting: richMessage({ text: '欢迎 {name}！' }).describe('欢迎语：文字、图片、链接按钮任意组合'),
}),
setup({ config, api }) {
  // …
  await sendRich(api, chatId, cfg.greeting, { vars: { name, chat: title }, replyTo, threadId })
}
```

- `sendRich` 会处理说明文字超过 1024 字的情况（另发一条文字），HTML 有错时退回纯文字。
- 命令里收消息用 `richFromInput(commandInput(ctx), ctx.message.reply_to_message)`：会保留 Telegram 的粗体、链接等格式，最后几行 `[文字](https://网址)` 会变成按钮；返回的 `invalid` 是格式不对的按钮行。
- 列表里尽量给每一项配按钮（查看、删除、开奖……），回调数据加上插件自己的前缀，处理时重新检查权限。

### 后台数据

插件可以用 `dataView` 把数据（笔记、警告记录、订阅……）展示在 Web 后台群组页的“数据”标签里，群管理员能搜索、翻页，可选地删除：

```ts
import { DataViewError, definePlugin, paginate } from '@meijiji/sdk'

setup({ dataView, kv }) {
  dataView({
    id: 'notes',                       // 插件内唯一，小写字母开头
    title: '笔记',
    columns: [
      { key: 'name', label: '名称' },
      { key: 'count', label: '次数', type: 'number' },
      { key: 'at', label: '时间', type: 'time' }, // 毫秒时间戳，后台按用户的语言格式化
    ],
    async list(chatId, { offset, limit, query }) {
      const all = await loadAll(chatId)
      const { items, total } = paginate(all, { offset, limit, query }, (n) => [n.name, n.text])
      return { total, items: items.map((n) => ({ key: n.name, values: { name: n.name, count: n.count, at: n.at } })) }
    },
    // 不提供 remove 就是只读
    async remove(chatId, key, by) {
      if (!canRemove(by.id)) throw new DataViewError('只有创建者可以删除') // 这句话会显示给管理员
      return deleteNote(chatId, key) // 返回是否真的删除了
    },
    removeConfirm: '删除后群里的 #名称 就不能用了。', // 可选：删除前额外的提醒
  })
}
```

- 只有能管理这个群的人（和平台超管）能看到；插件的 `scope` 不包含这类聊天时不显示。
- 后台删除会记进“操作日志”，删除后插件需要发出的事件（例如解除警告的 `MODERATION_EVENT`）由插件自己在 `remove` 里发。
- 数据在 kv 里、条数不多时用 `paginate` 过滤分页；数据在数据表里请直接用 SQL 的 `limit` / `offset`。
- 示例见 `plugins/notes`（kv）和 `plugins/federation`（数据表、删除权限检查）。

想让管理员在后台**新增和编辑**，再提供表单：

```ts
dataView({
  id: 'filters',
  title: '关键词回复',
  columns: [/* … */],
  createLabel: '添加关键词',          // 新增按钮的文字，可选
  form: z.object({                  // 和配置一样用 zod 描述，后台自动生成表单
    keyword: z.string().trim().min(1).max(100).default('').describe('关键词'),
    reply: richMessage().describe('回复内容'),
  }),
  async load(chatId, key) {         // 编辑时读出原来的值；返回 undefined 表示已经不存在
    return (await kv.get(`f:${chatId}`))?.[key]
  },
  async save(chatId, key, values, by) {
    // key 为 null 是新增；可以抛 DataViewError 拒绝（文字会显示给管理员）
    // 返回这一行的 key，会记进操作日志
  },
  list, remove,
})
```

后台按 `form` 校验后才调用 `save`，新增和修改都会记进“操作日志”。`save` 也可以用来“执行”一件事，例如抽奖插件的 `save` 是发起一次抽奖。

### 隐私模式

Bot 默认开着隐私模式：在群里不是管理员时，只能收到命令、回复 Bot 的消息和入群退群等系统消息。
需要读取普通消息的插件（反垃圾、关键词回复等）请在插件说明里提醒用户把 Bot 设为管理员。

## 5. 测试

```ts
import { createTestBot } from '@meijiji/testing'
import { expect, it } from 'vitest'
import hello from '../src'

it('回复问候', async () => {
  const t = await createTestBot({ plugins: [hello] })
  const group = t.group()
  const admin = t.user({ first_name: 'Alice' })
  t.setMember(group.id, admin.id, 'administrator') // 默认所有人都是普通成员

  await t.message(group, admin, '/hello')
  expect(t.lastText()).toBe('你好，Alice')

  await t.advance(60_000)           // 拨快假时钟，并执行到期的延时任务
  expect(t.callsOf('deleteMessage')).toHaveLength(0)
  await t.dispose()
})
```

`t.calls` 记录了所有 Bot API 调用（方法名、参数和返回值 `result`），可以直接断言。其他常用的：

- `t.failOn('copyMessage', 403, 'Forbidden: bot was blocked by the user')`：让下一次调用失败，测试错误处理。
- `t.request(method, path, { body, headers })`：向插件的 HTTP 路由发请求。
- 插件用 `background()` 启动的任务，`t.message()` 等方法会等它做完再返回。
- 后台数据视图可以直接测：`t.instance.dataViews` 里能找到插件注册的视图，调用它的 `list` / `remove`。
- 测试里发送消息不限流；需要访问外部网址的插件，建议像 `plugins/rss` 那样允许注入抓取函数，测试时换成假的。

## 6. 发布到 npm

写好的插件可以发布到 npm，别人用 `pnpm meijiji add <包名>` 安装，重启后生效。

1. 包名随意，建议用 `meijiji-plugin-<名字>` 或 `@你的组织/meijiji-plugin-<名字>`。
2. `package.json` 里加上关键词和插件 ID，插件市场靠它们搜索和检查冲突：

   ```json
   {
     "name": "meijiji-plugin-weather",
     "version": "1.0.0",
     "type": "module",
     "keywords": ["meijiji-plugin"],
     "meijiji": { "id": "weather" },
     "exports": { ".": "./dist/index.js" },
     "peerDependencies": { "@meijiji/sdk": "^0.1.0" },
     "devDependencies": { "@meijiji/sdk": "^0.1.0", "@meijiji/testing": "^0.1.0" }
   }
   ```

3. 入口文件 `export default definePlugin({...})`。发布前编译成 JavaScript（仓库里的插件直接导出 TypeScript 源码，是因为由 tsx 运行；npm 上的包不应该依赖这一点）。
4. `@meijiji/sdk` 放在 `peerDependencies`，使用平台安装的那一份，不要打包进去。
5. 数据表名必须以插件 ID 开头（例如 `weather_cities`），插件 ID 不能和已有插件重复。

安装时平台只检查包名、关键词和 ID 冲突，不审查代码；在 README 里写清楚插件会做什么、访问哪些外部服务。
