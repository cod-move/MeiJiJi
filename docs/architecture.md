# 架构设计（TypeScript + grammY）

> 状态：草案 v0.1 · 2026-12-16
> 项目代号暂用 `tgp`（包名 `@tgp/*`），正式名称待定。

## 1. 设计目标

1. **插件优先**：除了运行时底座，所有业务功能（包括群管）都写成插件，官方插件本身就是示例。
2. **好写插件**：一个文件、一个 `definePlugin()` 就能写出带配置、带存储、带定时任务的插件，不需要了解平台内部。
3. **好部署**：默认 SQLite 单进程，`docker run` 一条命令跑起来；需要扩展时再换成 PostgreSQL + Redis。
4. **稳定**：一个插件抛异常不影响其他插件；发送消息自动遵守 Telegram 限流。

## 2. 技术选型

| 领域          | 选型                                                                                                                                                                                                           | 说明                                                 |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 运行时        | Node.js 22+ LTS                                                                                                                                                                                                | 同时尽量保持对 Bun 的兼容                            |
| 语言          | TypeScript（strict、ESM）                                                                                                                                                                                      |                                                      |
| Telegram 框架 | grammY                                                                                                                                                                                                         | Composer、中间件、过滤查询、类型都很成熟             |
| grammY 生态   | `@grammyjs/runner`（并发长轮询）<br>`@grammyjs/conversations`（多步对话）<br>`@grammyjs/menu`（按钮菜单）<br>`@grammyjs/auto-retry`（429 重试）<br>`@grammyjs/i18n`（Fluent 国际化）<br>`@grammyjs/parse-mode` | 平台统一装好，插件直接用                             |
| 配置 Schema   | Zod                                                                                                                                                                                                            | 插件声明配置；转成 JSON Schema 后自动生成设置界面    |
| 数据库        | Drizzle ORM                                                                                                                                                                                                    | 默认 SQLite，可选 PostgreSQL；插件可以自带表和迁移   |
| 缓存、队列    | 内置内存实现，可选 Redis（BullMQ）                                                                                                                                                                             | 单机不需要 Redis                                     |
| HTTP          | Hono                                                                                                                                                                                                           | 接收 Webhook、对外 API、插件自定义路由、托管管理后台 |
| 管理后台      | React + Vite                                                                                                                                                                                                   | 用 Telegram Login 或 Mini App initData 登录          |
| 工程          | pnpm workspace，tsdown 或 tsup 打包，Vitest 测试，Biome 检查格式                                                                                                                                               |                                                      |

## 3. 仓库结构（monorepo）

```
packages/
  sdk/          插件作者只依赖这个包：definePlugin、类型、z（重导出 Zod）、工具函数
  core/         运行时：Bot 管理、插件加载、路由网关、权限、配置、调度、发送队列、事件总线
  storage/      Drizzle schema，SQLite / PostgreSQL 适配器，KV 存储
  testing/      模拟 Update 和 Bot API，给插件写单元测试用
  cli/          tgp create-plugin / tgp dev / tgp build
  web/          管理后台（React）
plugins/        官方插件（每个插件一个包，和第三方插件的写法完全一样）
  admin/  captcha/  welcome/  antispam/  filters/  notes/  logger/ ...
apps/
  server/       部署入口：读取配置、组装 core 和插件
docs/
```

插件以 npm 包形式发布。约定 `package.json` 里加 `"keywords": ["tgp-plugin"]` 和一个 `"tgp"` 字段，以后的插件市场直接从 npm 索引，不需要自建仓库。

## 4. 运行时架构

```
Telegram ──(长轮询 runner / Webhook via Hono)──▶ BotInstance (grammY Bot)
                                                   │
                         ┌─────────────────────────┴───────────────────────────┐
                         │ 平台中间件（顺序执行）                                 │
                         │ 1. 错误边界、日志、计时                                │
                         │ 2. sequentialize（同一个 chat 内顺序处理）              │
                         │ 3. 上下文增强：ctx.chatConfig / ctx.user / ctx.t (i18n) │
                         │ 4. 权限解析：缓存群管理员列表，算出用户角色               │
                         └─────────────────────────┬───────────────────────────┘
                                                   ▼
                          插件网关：为每个插件挂一个 Composer
                          bot.filter(已在此 chat 启用 && 满足 scope)
                             .errorBoundary(隔离该插件的异常)
                             .use(plugin.composer)
                                                   │
           ┌──────────────┬───────────────┬────────┴──────┬──────────────┐
           ▼              ▼               ▼               ▼              ▼
       Storage        Scheduler        EventBus      SendQueue       HttpRouter
     (命名空间隔离)    (cron/延时，持久化)  (插件间通信)    (限流+重试)     (插件路由)
```

关键点：

- **多 Bot**：一个进程可以跑多个 Bot（每个 token 一个 `BotInstance`）。插件代码只有一份，但配置和数据按 `(botId, chatId, pluginId)` 隔离。
- **按群启用插件**：网关用 grammY 的 `filter` 在中间件层判断插件是否启用，不需要重载代码，所以启用和停用是即时生效的。
- **插件之间的处理顺序**：插件按 `priority` 排序。比如反垃圾插件优先级高，它删掉消息后不调用 `next()`（grammY 的标准写法），后面的关键词回复就不会再触发。入群这类事件型消息，处理完应调用 `next()` 继续往下传。
- **发送队列**：所有主动推送（广播、定时发布、订阅推送）都经过 SendQueue，按全局约 30 条/秒、单群约 20 条/分钟限流；收到 429 时按 `retry_after` 等待后重试。处理 update 时的直接回复走 auto-retry 即可。
- **热加载的边界**：Node 的 ESM 模块卸载不了，所以生产环境里，安装或升级插件需要重启进程（可以做成平滑重启）；启用、停用和改配置不用重启。开发时 `tgp dev` 用文件监听自动重启。

## 5. 插件 API 设计（草案）

### 5.1 最小示例

```ts
import { definePlugin, z } from '@tgp/sdk'

export default definePlugin({
  id: 'welcome',
  name: '入群欢迎',
  version: '1.0.0',
  scope: ['group', 'supergroup'], // 生效的聊天类型
  permissions: ['messages:send', 'messages:delete'],

  // 声明式配置：平台自动生成群内设置菜单和后台表单
  config: z.object({
    text: z.string().default('欢迎 {name} 加入 {chat}！').describe('欢迎语'),
    deleteAfter: z.number().int().min(0).default(120).describe('多少秒后自动删除，0 为不删'),
  }),

  setup({ composer, config, schedule, i18n }) {
    composer.on('message:new_chat_members', async (ctx) => {
      const cfg = await config.get(ctx) // 当前群的配置
      for (const m of ctx.message.new_chat_members) {
        const msg = await ctx.reply(
          cfg.text.replace('{name}', m.first_name).replace('{chat}', ctx.chat.title),
        )
        if (cfg.deleteAfter > 0) {
          await schedule.after(cfg.deleteAfter * 1000, 'delete', {
            chatId: ctx.chat.id,
            messageId: msg.message_id,
          })
        }
      }
    })

    // 定时任务处理函数：持久化，进程重启后照样执行
    schedule.handle('delete', async ({ api }, p: { chatId: number; messageId: number }) => {
      await api.deleteMessage(p.chatId, p.messageId).catch(() => {})
    })
  },
})
```

### 5.2 `setup` 能拿到的东西

| 名称                           | 作用                                                                                                            |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `composer`                     | grammY 的 Composer，插件的全部消息处理都挂在这里，写法和普通 grammY 完全一样                                    |
| `command(name, opts, handler)` | 注册命令的语法糖：自动加入 `/help` 和 `setMyCommands`，`opts.role` 控制谁能用（`admin` / `owner` / `everyone`） |
| `config`                       | 读写当前 chat 或全局的配置，类型由 Zod 推导                                                                     |
| `kv`                           | 按插件隔离的键值存储，`kv.chat(ctx)` / `kv.user(ctx)` / `kv.global`                                             |
| `db`                           | Drizzle 实例；插件可以自带 `schema.ts` 和迁移，表名自动加插件前缀                                               |
| `schedule`                     | `cron(expr, name)` / `after(ms, name, payload)` / `handle(name, fn)`                                            |
| `events`                       | `emit` / `on`，比如 `antispam` 发出 `user.flagged`，`logger` 订阅它                                             |
| `http`                         | 注册路由：`http.post('/hook/:token', handler)`，挂载在 `/plugins/<id>/` 下                                      |
| `send`                         | 走发送队列的 API，用于广播和推送                                                                                |
| `i18n`                         | 插件自带 `locales/*.ftl`                                                                                        |
| `logger`                       | 带插件前缀的结构化日志                                                                                          |
| `ai`（P1 阶段）                | 统一的大模型调用接口，按群或用户统计配额                                                                        |

### 5.3 生命周期

`setup`（每次启动）→ `onInstall` / `onUpgrade(fromVersion)`（迁移数据）→ `onEnable(chat)` / `onDisable(chat)` → `onUninstall`（可选择是否清理数据）。

### 5.4 插件依赖

在 `dependencies: { 'core-admin': '^1.0.0' }` 里声明。被依赖的插件可以用 `exports` 暴露服务，比如 `admin` 插件暴露 `warn(user, reason)`，其他插件通过 `use('core-admin')` 拿到带类型的服务。

### 5.5 测试

```ts
import { createTestBot } from '@tgp/testing'
import welcome from '../src'

test('新成员入群时发送欢迎语', async () => {
  const t = await createTestBot({ plugins: [welcome] })
  await t.newMembers(t.group({ title: 'G' }), [t.user({ first_name: 'Alice' })])
  expect(t.lastText()).toBe('欢迎 Alice 加入 G！')
})
```

## 6. 权限模型

- **平台角色**：平台超管（运维平台的人）、Bot 所有者，在配置文件里或后台设置。
- **聊天角色**：从 `getChatAdministrators` 获取后缓存，收到 `chat_member` 更新时刷新；可以细分到具体权限，比如 `can_restrict_members`。
- **插件权限声明**：插件在 `permissions` 里声明需要的能力，安装时展示给用户确认；运行时由 SDK 包装的 API 做校验（防误用，不是安全沙箱）。
- **不受信任的第三方插件**：第一版不做进程级隔离，文档里明确说明"安装插件等于信任插件"。以后可以考虑用 Worker 或子进程隔离。

## 7. 配置分层

`默认值（Zod default）` → `全局配置（Bot 级别）` → `群组配置`，下层覆盖上层。在群里输入 `/settings` 会弹出 `@grammyjs/menu` 生成的按钮菜单，Web 后台用同一份 JSON Schema 渲染表单。

## 8. 部署形态

| 模式 | 组成                                  | 适合                               |
| ---- | ------------------------------------- | ---------------------------------- |
| 精简 | 单进程 + SQLite + 长轮询              | 个人或小群，一条 `docker run` 命令 |
| 标准 | 单进程 + PostgreSQL + Webhook         | 公开 Bot                           |
| 扩展 | 多实例 + PostgreSQL + Redis（BullMQ） | 大量群组或多 Bot 托管              |

可选：自建 Local Bot API Server，解除大文件上传和下载的限制。

## 9. 里程碑

| 阶段        | 内容                                                                                                           |
| ----------- | -------------------------------------------------------------------------------------------------------------- |
| M0 底座     | `sdk`、`core`（插件加载、网关、配置、KV、调度、发送队列）、`testing`、`cli create-plugin`，以及 `apps/server`  |
| M1 群管插件 | `admin`（ban/mute/kick/warn）、`captcha`、`welcome`、`antispam`、`filters`、`notes`、`logger`、`settings` 菜单 |
| M2          | `support`（私聊客服）、`rss`、`webhook-relay`、`channel-scheduler`、`ai-chat`，以及 Web 后台第一版             |
| M3          | 积分签到、抽奖、Stars 付费群、联合封禁、插件市场（基于 npm 索引）                                              |

## 10. M0 实现状态（2026-12-16）

已完成：`sdk`、`core`、`testing`、`apps/server`、示例插件 `welcome`，以及 24 个测试。

和上面设计的差异，都是有意推迟或简化的：

- **存储**：M0 用 Node 内置的 `node:sqlite` 实现键值和任务两张表，没有引入 Drizzle。插件目前只有 `kv`，`db`（插件自带表）推迟到 M1。
- **还没做**：`http`（插件路由）、Webhook 模式、`ai`、`exports` / `use()` 插件依赖、生命周期钩子（onInstall 等）、插件级 i18n、`/settings` 按钮菜单、`cli create-plugin`、打包发布流程。M0 的配置界面是 `/config` 和 `/set` 命令，它们已经通过 JSON Schema 读取配置项说明，以后的按钮菜单和 Web 后台复用同一份数据。
- **延时任务至多执行一次**：先删除再执行，失败只记日志，不重试。
- **单进程**：调度器没有分布式锁，多实例部署时会重复执行任务，到 M3 再处理。

## 11. 待定问题

- 正式项目名和 npm 组织名
- 开源许可证：MIT（方便商用、利于传播）还是 AGPL（防止闭源托管）
- 是否从第一版就支持多 Bot（建议支持，后期再加改动很大）
- 是否从第一版就提供 Web 后台，还是先只用群内 `/settings` 菜单
