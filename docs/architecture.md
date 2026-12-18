# 架构设计（TypeScript + grammY）

> 状态：草案 v0.1 · 2026-12-16
> 项目名 MeiJiJi，npm 包名 `@meijiji/*`（早期代号 tgp，数据库表 `_tgp_*` 等内部标识沿用这个代号）。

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
| 数据库 | Kysely（2026-12-16 由 Drizzle 改为 Kysely） | 同一份查询和迁移代码可以跑在 SQLite 和 PostgreSQL 上；插件可以自带表和迁移 |
| 缓存、队列    | 内置内存实现，可选 Redis（BullMQ）                                                                                                                                                                             | 单机不需要 Redis                                     |
| HTTP | Node 内置 http + 自写的小路由（2026-12-16 由 Hono 改为不引入框架） | 接收 Webhook、插件自定义路由；处理函数用 Web 标准的 Request / Response，以后要换框架也容易 |
| 管理后台 | Vue 3 + Vite（2026-12-16 由 React 改为 Vue） | 构建成静态文件，由平台的 HTTP 服务在 /admin/ 提供；用 Bot 发的一次性链接或 Telegram 登录按钮登录 |
| 工程          | pnpm workspace，tsdown 或 tsup 打包，Vitest 测试，Biome 检查格式                                                                                                                                               |                                                      |

## 3. 仓库结构（monorepo）

```
packages/
  sdk/          插件作者只依赖这个包：definePlugin、类型、z（重导出 Zod）、工具函数
  core/         运行时：Bot 管理、插件加载、路由网关、权限、配置、调度、发送队列、事件总线
  storage/      （已并入 core/src/storage）SQLite 存储、Kysely 方言、KV 存储
  testing/      模拟 Update 和 Bot API，给插件写单元测试用
  cli/          create-plugin 脚手架、meijiji 插件市场命令
  web/          （已改为 apps/admin）管理后台
plugins/        官方插件（每个插件一个包，和第三方插件的写法完全一样）
  admin/  captcha/  welcome/  antispam/  filters/  notes/  logger/ ...
apps/
  server/       部署入口：读取配置、组装 core 和插件
docs/
```

插件以 npm 包形式发布。约定 `package.json` 里加 `"keywords": ["meijiji-plugin"]` 和一个 `"meijiji"` 字段，以后的插件市场直接从 npm 索引，不需要自建仓库。

## 4. 运行时架构

```
Telegram ──(长轮询 runner / Webhook)──▶ BotInstance (grammY Bot)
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
- **热加载的边界**：Node 的 ESM 模块卸载不了，所以生产环境里，安装或升级插件需要重启进程（可以做成平滑重启）；启用、停用和改配置不用重启。开发时 `pnpm dev` 用文件监听自动重启。

## 5. 插件 API 设计（草案）

### 5.1 最小示例

```ts
import { definePlugin, z } from '@meijiji/sdk'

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
| `db<表类型>()` | Kysely 实例；插件在 `migrations` 里建表，表名必须以插件前缀开头（启动时检查） |
| `schedule`                     | `cron(expr, name)` / `after(ms, name, payload)` / `handle(name, fn)`                                            |
| `events`                       | `emit` / `on`，比如 `antispam` 发出 `user.flagged`，`logger` 订阅它                                             |
| `http` | 注册路由：`http.post('/hook/:token', handler)`，挂载在 `/b/<botId>/<插件 id>/` 下 |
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
import { createTestBot } from '@meijiji/testing'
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
| 扩展 | 多实例 + PostgreSQL + Webhook         | 高可用、大量群组或多 Bot 托管      |

可选：自建 Local Bot API Server，解除大文件上传和下载的限制。部署步骤见 [deploy.md](deploy.md)。

## 9. 里程碑

| 阶段        | 内容                                                                                                           |
| ----------- | -------------------------------------------------------------------------------------------------------------- |
| M0 底座     | `sdk`、`core`（插件加载、网关、配置、KV、调度、发送队列）、`testing`、`cli create-plugin`，以及 `apps/server`  |
| M1 群管插件 | `admin`（ban/mute/kick/warn）、`captcha`、`welcome`、`antispam`、`filters`、`notes`、`logger`、`settings` 菜单 |
| M2          | `support`（私聊客服）、`rss`、`webhook-relay`、`channel-scheduler`、`ai-chat`，以及 Web 后台第一版             |
| M3          | 积分签到、抽奖、Stars 付费群、联合封禁、插件市场（基于 npm 索引）                                              |
| M4          | PostgreSQL、Docker 部署、多实例、后台操作日志和插件数据管理、开源发布准备（AGPL-3.0、CI、npm 包）              |
| M5          | 按钮菜单、图文按钮消息、后台新增和编辑数据、套餐（SaaS 模式）                                                  |

## 10. M0 实现状态（2026-12-16）

已完成：`sdk`、`core`、`testing`、`apps/server`、示例插件 `welcome`，以及 24 个测试。

和上面设计的差异，都是有意推迟或简化的：

- **存储**：M0 用 Node 内置的 `node:sqlite` 实现键值和任务两张表，没有引入 Drizzle。插件目前只有 `kv`，`db`（插件自带表）推迟到 M1。
- **还没做**：`http`（插件路由）、Webhook 模式、`ai`、`exports` / `use()` 插件依赖、生命周期钩子（onInstall 等）、插件级 i18n、`/settings` 按钮菜单、`cli create-plugin`、打包发布流程。M0 的配置界面是 `/config` 和 `/set` 命令，它们已经通过 JSON Schema 读取配置项说明，以后的按钮菜单和 Web 后台复用同一份数据。
- **延时任务至多执行一次**：先删除再执行，失败只记日志，不重试。
- **单进程**：调度器没有分布式锁，多实例部署时会重复执行任务，到 M3 再处理。

### M1 进度（2026-12-16）

已完成第一批群管插件：`admin`、`captcha`、`antispam`、`filters`、`notes`、`logger`。插件之间不直接依赖，通过 `MODERATION_EVENT` 事件协作。SDK 新增了 `now()` 和一组群管工具（见插件开发指南）。

之后又完成了：
- `/settings` 按钮菜单：完全由配置 Schema 生成，插件不用写界面代码。callback_data 用配置项序号而不是名字，避免超过 64 字节；等待管理员输入的状态只存在内存里，5 分钟过期。
- 生命周期钩子：`onInstall` / `onUpgrade`（平台在 `meta:<botId>` 里记录每个插件上次运行的版本）、`onStart` / `onStop`、`onEnable` / `onDisable`。卸载钩子暂不提供。
- `pnpm create-plugin` 脚手架（`packages/cli`），生成的代码符合项目的 Biome 格式。

- 多语言：每条 update 解析出 `ctx.meijiji.locale`（聊天设置 → 私聊用户语言 → 平台默认），平台内置提示和插件文本都按它选择；新增 `/lang` 命令。插件用简单的键值字典（`locales` + `i18n.t`），没有采用原计划的 Fluent，好处是零依赖、插件写在一个文件里即可。目前只有 `welcome` 改成了多语言，其他插件的文本还是中文；命令菜单里的命令说明也还是单一语言。

- 插件数据库：采用 Kysely 而不是原计划的 Drizzle，因为同一份查询和迁移代码可以同时跑在 SQLite 和 PostgreSQL 上，插件作者只写一份。实现要点：
  - SQLite 仍用 Node 内置的 `node:sqlite`，包一层适配 Kysely 自带的 SQLite 方言，不需要额外的原生驱动；KV、任务和插件表共用一个连接。
  - 插件在 `definePlugin` 里声明 `migrations`，平台启动时用 Kysely 的 Migrator 执行；每个插件单独记录已执行的迁移（`_tgp_<前缀>migrations` 表）。
  - 表名必须以「插件 ID（短横线换成下划线）+ 下划线」开头，迁移后检查，不符合就启动失败。
  - 存储接口新增可选的 `getDialect()`；纯内存的 `MemoryStorage` 不支持 SQL，平台、测试工具和 `DATABASE=:memory:` 的默认存储都改成了内存 SQLite。
  - 新增示例插件 `checkin`（签到积分），同时演示数据表、迁移和多语言。

M1 已全部完成。

已知限制（数据库）：
- 所有 Bot 共用同一个数据库，插件表需要自己存 `bot_id` 区分（`kv` 是自动按 Bot 隔离的）。
- KV 和插件表共用一个 SQLite 连接：插件在事务里 await 其他异步操作时，期间别的 update 写入的 KV 也会落在这个事务里。请让事务只包含数据库操作、尽量短。
- PostgreSQL 存储还没实现；到时 `bigint` 列在 pg 驱动里默认读出来是字符串，插件需要注意。

已知限制：
- 笔记和关键词回复目前只支持文字，不支持图片、文件等媒体。
- 无法用 `@username` 指定管理命令的对象（Bot API 不能把用户名解析成用户 ID），只能回复消息、文字提及或填数字 ID。
- 刷屏计数只存在内存里，重启后清零；多实例部署时各算各的。
- 验证通过后的欢迎语：welcome 和 captcha 是独立插件，开启验证时欢迎语会在入群时立刻发出，而不是验证通过后。

### M2 进度（2026-12-16）

已完成：
- **HTTP 服务**：没有引入 Hono，用 Node 内置 http 加一个几十行的路由。处理函数是 Web 标准的 `Request` → `Response`，测试时直接调用路由、不占端口。插件路由挂在 `/b/<botId>/<插件 id>/` 下（因为每个 Bot 各 setup 一次插件，路径里要带 Bot ID），另有 `/healthz`。请求体上限 1 MiB。
- **Webhook 模式**：`webhook: true` 时启动时调用 setWebhook，地址是 `/tg/<botId>`；用由 token 推导出的固定密钥校验 `X-Telegram-Bot-Api-Secret-Token`。处理超过 20 秒先回复 Telegram，避免重复推送。
- **周期任务改为跟随平台时钟**：原来由 croner 自己计时，测试里无法触发；现在只用 croner 计算下次执行时间，在调度器的 tick 里执行。
- **SDK 新增**：`http`、`isEnabled(chatId)`、`fetchPublic`（拒绝内网地址，防止有人借 Bot 访问服务器内网）、`escapeHtml`、`truncate`。测试工具新增 `request`、`failOn`、调用返回值记录，测试中不限流。
- **插件**：`support`（私聊客服）、`webhook-relay`（推送地址 + GitHub 事件）、`rss`（数据表 + 周期任务 + 条件请求）。三个新插件都带中英文文本。

第二批（同日）：
- **AI 服务**：SDK 定义统一的 `AiService` / `AiProvider`，插件通过 `ctx.ai.chat()` 调用，拿不到密钥。core 自带两种接入：OpenAI 兼容接口（用 fetch 调 `/chat/completions`，覆盖 OpenAI、DeepSeek、通义千问、Kimi、智谱、Ollama、vLLM）和 Claude 原生接口（官方 `@anthropic-ai/sdk`，默认 `claude-opus-5-5`，默认开启服务端 fallbacks，可配 effort）。错误统一成 `AiError`（unavailable / refused / rate_limited / auth / failed），单次请求 3 分钟超时。
- **后台任务** `background()`：同一个聊天的 update 按顺序处理，插件里直接 await 慢操作会卡住整个聊天；后台任务不阻塞，平台停止时最多等 10 秒，测试工具自动等待。
- **SDK 新增**按时区换算时间的工具（处理夏令时）。测试工具新增 `channel()` 和假 AI 接入。
- **插件**：`channel-scheduler`（私聊里定时发布到频道，每次发布前重新确认发布人仍是管理员）、`ai-chat`（私聊对话、群里 @Bot 或回复触发，每人每日次数限制，上下文记忆）。
- 修复 `create-plugin`：插件数组被格式化成多行（末尾带逗号）后，追加插件会写出 `rss,, x`。

第三批（同日）：Web 后台第一版，M2 完成。
- **后台接口**在 core（`/admin/api/...`），页面在 `apps/admin`（Vue 3 + Vite + vue-router），构建后由同一个 HTTP 服务在 `/admin/` 提供，不需要单独部署。
- **登录**：私聊 Bot 发 `/admin` 拿一次性链接（5 分钟、只能用一次，令牌放在 # 后面，不会进服务器日志），或者 Telegram 登录按钮（校验签名，1 小时内有效，同一份数据不能重放）。会话 Cookie 是 HttpOnly + SameSite=Strict，https 下加 Secure；存储里只保存令牌和会话 ID 的哈希。
- **权限**：超管看所有群、改全局配置；群管理员只看自己管理的群。修改类请求必须是 JSON 且 Origin 是 `PUBLIC_URL`，防跨站请求伪造；页面带严格的 CSP。
- **群记录**（`ChatRegistry`）：Bot 在群里收到 update 时记录群信息，新群和每天一次用 `getChatAdministrators` 拉管理员名单；`chat_member` 更新随时增减；Bot 离开群时删除。名单只是候选，每次访问还会用 `getChatMember` 确认（缓存 5 分钟）。
- **平台改动**：存储接口新增 `kvList`；HTTP 路由支持末段通配（`/admin/*path`），精确路由优先；配置服务支持按项恢复默认（`update(set, unset)`）；内置命令 `/admin`。
- `pnpm mock:admin` 用测试工具模拟 Bot 和群，开发后台页面不需要真实 Bot。

已知限制（第三批）：
- 后台只能管理群和频道的插件开关、配置；还不能看日志、管理插件自己的数据（笔记、关键词等），也不能管理私聊。
- 只记录部署后 Bot 收到过消息的群；以前就在、一直没人说话的群要在群里发一次消息（或 `/admin`）才会出现。
- 群管理员被撤职后，最多 5 分钟内（角色缓存）仍能访问那个群的后台。
- 登录按钮需要在 @BotFather 里设置域名；一个 Bot 只能绑定一个域名，多 Bot 部署时按钮只能用其中一个 Bot（`admin.loginWidget`）。
- 后台界面只有中文和英文。

已知限制（第二批）：
- AI 回复不是流式的，等模型全部生成完才发出；没有工具调用、图片理解。
- `ai-chat` 的每日次数按 UTC 日期计算；群里的对话记录全群共用。
- 频道定时发布复制的是原消息；相册（多张图一组）只会发出被回复的那一张。

已知限制（M2）：
- `fetchPublic` 在检查地址和建立连接之间，域名解析结果仍可能变化（DNS rebinding）；对安全要求高的部署请配合出站防火墙。
- Webhook 推送的限流计数只在内存里，多实例部署时各算各的。
- 私聊客服每个 Bot 只有一个客服群，不支持按话题（forum topic）分用户。

### M3 进度（2026-12-16）

第一批：M3 的四项都做了第一版（积分签到在 M1 已完成）。
- **抽奖** `giveaway`：按钮参与，`schedule.at` 到点开奖，加密安全随机数；开奖时可要求中奖者仍在群里；支持提前开奖、取消、重抽（排除之前的中奖者）。参与人数合并刷新，避免频繁编辑消息。开奖后发出 `giveaway.ended` 事件。
- **Stars 付费群** `paid-group`：按月订阅用 `createInvoiceLink` + `subscription_period`（Telegram 规定 30 天），一次性付费用普通 XTR 账单。付款前在 `pre_checkout_query` 里核对价格和收费方式。付款后发 24 小时有效、需要申请的入群链接，只自动通过付过款的人的申请。订阅到期加宽限期后移出（封禁再立即解封，以后还能重新加入）。用户可以在私聊里取消自动续费（`editUserStarSubscription`），超管可以退款（`refundStarPayment`）。
- **联合封禁** `federation`：联盟、成员群、联盟管理员、封禁记录四张表。封禁时逐个群执行；被封禁的人进群或发言时自动移出（“没有被封禁”的结果缓存 10 分钟）。订阅 `moderation` 事件：联盟管理员用 admin 插件的 `/ban` 永久封禁时自动同步。私聊申诉发给联盟创建者，一键解封或驳回。优先级 110，排在入群验证之前。
- **插件市场**：npm 就是插件索引（关键词 `meijiji-plugin`），不自建服务。`pnpm meijiji search/info/add/remove/list` 用 pnpm 把包装进 `apps/server`，并写入 `apps/server/plugins.json`；服务启动时按清单动态 import，校验导出内容。core 新增 `marketplace` 模块（搜索、读取包信息、校验包名、加载插件包）。后台新增“插件”页面（超管）：已安装列表和 npm 搜索（服务端代为请求，缓存 5 分钟），只显示安装命令，不能在网页上安装。
- 测试工具的假 API 新增 `createInvoiceLink`、`createChatInviteLink` 的返回值。

已知限制（M3 第一批）：
- Stars 付款、订阅续费、退款都只在测试里用模拟的 update 验证过，没有在真实 Telegram 上跑过。
- 付费群只认 Bot 记录的付款；Bot 加入前就在群里的成员、或者管理员手动拉进来的人不受影响。用户付款后如果 24 小时内没用链接，可以再点一次购买按钮拿新链接（不会重复收费）。
- 联合封禁不会追溯：加入联盟前就在群里的被封禁者，要等他发言或重新进群时才会被移出（Bot API 不能列出群成员）。封禁在每个群依次执行，成员群很多时会慢。
- 插件市场装的包以 Bot 的全部权限运行，平台不做沙箱隔离；升级插件要先 remove 再 add。
- 调度器仍然没有分布式锁，只支持单实例部署（M4 已解决）。

### M4 进度（2026-12-17）

- **PostgreSQL**：`PostgresStorage`（`pg` 驱动），`DATABASE=postgres://…` 时启用。kv 和任务表、平台和插件的 Kysely 迁移两种数据库共用一份代码。int8 解析成 number（群 ID、毫秒时间戳都在安全整数范围内）。
- **部署**：多阶段 Dockerfile（构建后台页面，只保留运行依赖，以 node 用户运行，自带健康检查）、docker-compose（Bot + PostgreSQL 17）、[部署指南](deploy.md)。
- **多实例**：没有引入 Redis，全部用 PostgreSQL 本身的能力：
  - 存储接口新增原子操作 `kvSetIfAbsent`（锁、去重）、`kvIncr`（固定窗口计数）、`jobsClaim`（`DELETE … RETURNING`，PostgreSQL 上加 `FOR UPDATE SKIP LOCKED`），三种存储都实现。插件通过 `kv.setIfAbsent` / `kv.incr` 使用。
  - 可选的 `exclusive(name, fn)`（咨询锁）：启动时的迁移和 `onInstall` / `onUpgrade` 只由一个实例执行。
  - 可选的 `publish` / `subscribe`（LISTEN/NOTIFY）：`CacheBus` 让插件开关和群语言的缓存在所有实例上失效；LISTEN 连接断开重连后清空全部缓存。
  - cron 每次运行前用 `kvSetIfAbsent('cron', '<Bot>:<插件>:<序号>:<计划时间>')` 抢占；延迟任务由 `jobsClaim` 分批领取。
  - `/settings` 等待输入的状态、防刷屏和 webhook-relay 的限流计数、抽奖的刷新去重、后台登录按钮的防重放都改成存数据库。
  - 不用 Redis 的原因：PostgreSQL 已经是多实例的必需品，再加一个服务会让部署和测试都更复杂；平台需要的锁、计数、队列和通知 PostgreSQL 都能做，且和业务数据在同一个事务边界里。Telegram 的 update 量对单个 PostgreSQL 来说压力很小。以后真遇到瓶颈，存储接口可以换实现。
- **后台增强**：平台表 `_tgp_audit` 记录群管操作（订阅 `MODERATION_EVENT`）和后台操作（开关插件、改配置、删除数据），保留 90 天，按时间倒序、游标分页。SDK 新增 `dataView`：插件声明列、`list` 和可选的 `remove`，后台群组页新增“数据”和“操作日志”标签。官方插件提供了笔记、关键词回复、警告记录、联盟封禁、RSS 订阅、积分榜、抽奖、付费成员八个视图。
- **开源准备**：AGPL-3.0、CONTRIBUTING、GitHub Actions（lint、类型检查、SQLite 和 PGlite 测试、真实 PostgreSQL 驱动测试、Docker 构建）。`@meijiji/sdk`、`@meijiji/core`、`@meijiji/testing` 可以发布到 npm：包内相对导入写 `.ts`，`tsc` 构建时改写成 `.js`，`publishConfig.exports` 指向 `dist`；工作区里仍直接用源码。
- **测试**：所有测试可以在 PGlite（WASM 版 PostgreSQL）上运行（`pnpm test:pg`）；PGlite 只有一个会话，咨询锁和跨连接 NOTIFY 由 CI 里的真实 PostgreSQL 验证。

已知限制（M4）：
- 多实例时同一个群的 update 不保证按顺序处理；发送队列和 Telegram 限速按实例各自计算（遇到 429 自动重试）。
- 群管理员名单缓存 5 分钟、联合封禁的“没有被封禁”缓存 10 分钟，都是每个实例各自的。
- 防刷屏改成固定窗口计数，窗口交界处可能放过略多的消息。
- 延迟任务领取后、执行前进程崩溃，这个任务会丢失（至多执行一次）。
- 部分插件的 kv 数据是“读出整个对象、修改、写回”（例如笔记、关键词回复），多实例下两个管理员同时修改可能互相覆盖。
- 没有 SQLite 到 PostgreSQL 的数据迁移工具。
- Docker 镜像构建、真实 PostgreSQL 上的锁和 NOTIFY 只在 CI 配置里，本地没有验证过。

### M5 进度（2026-12-17）

- **按钮菜单**（`core/src/menu.ts`）：私聊 `/start` 是主菜单（加到群/频道的深链接、我管理的群、网页后台、套餐、帮助），群卡片能直接生成打开这个群的后台登录链接（`loginUrl(user, next)`）。Bot 被拉进群时发一条带“设置”“套餐”按钮的介绍。插件自己处理了 `/start` 时（例如客服插件）不显示主菜单：主菜单的 `/start` 注册在所有插件之后。回调前缀 `mj:`。
- **图文按钮消息**：SDK 的 `richMessage` / `sendRich` / `richFromInput`，zod `.meta({ widget: 'rich-message' })` 让 `/settings` 和后台识别。welcome、filters、notes 改用它；旧数据（纯文字）读取时自动转换，配置键名不变。
- **后台编辑数据**：`dataView` 新增 `form` / `load` / `save` / `createLabel`。后台接口 `GET …/item`、`POST …/save`（按表单校验），媒体上传 `POST /bots/:bot/media`（发到上传者和 Bot 的私聊换 file_id 再删除；路由可以单独设置请求体上限）和预览代理。关键词回复、笔记可以编辑，抽奖可以发起。
- **套餐（SaaS）**：`SaasService`（`core/src/saas.ts`），数据在 kv：`saas/settings`、`saas/plans`、`saas:sub:<Bot>`（每个群一条订阅）、`saas:trial:<Bot>`（试用标记，`kvSetIfAbsent` 保证只试用一次）。15 秒内存缓存。
  - 限制点只有两处：`BotInstance.isActive`（update 是否交给插件）和插件 ctx 的 `isEnabled`（定时任务等）。私聊不受限制。`/enable`、`/settings`、后台开关对套餐外的插件拒绝开启。
  - 每小时的 cron 检查到期：提前 3 天提醒、到期通知各一次（订阅上记 `reminded` / `expiredNotified`，续期时清除）。
  - 后台：超管的“套餐”页（设置、套餐编辑、已开通的群），群组页的“套餐”标签（状态、试用、申请；超管可开通和取消），插件列表显示锁定。开通、取消、试用、申请记进操作日志。
- **其他**：签到积分支持随机范围（`points` 到 `pointsMax`），签到、排行榜、关键词列表、笔记列表、抽奖列表都带按钮。

已知限制（M5）：
- 不接入支付，超管手动开通。套餐数据在 kv 里，多实例下两个超管同时修改套餐列表可能互相覆盖。
- 套餐缓存 15 秒，各实例独立；开通或到期后最多 15 秒生效。
- 定时发布（channel-scheduler）和 RSS 订阅还不能在后台编辑：定时发布的数据按用户私聊保存，不属于某个群。

## 11. 待定问题

- 正式项目名和 npm 组织名
- 是否从第一版就支持多 Bot（建议支持，后期再加改动很大）
