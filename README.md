# tgp — 可扩展的 Telegram 机器人平台

> 项目代号，正式名称待定。基于 TypeScript + [grammY](https://grammy.dev)。

所有功能都是插件：一个 `definePlugin()` 就能写出带配置、带存储、带定时任务的插件，
平台负责插件开关、权限、配置校验、限流和错误隔离。

## 快速开始

需要 Node.js 22.13+ 和 pnpm 10。

```powershell
pnpm install
Copy-Item .env.example .env   # 然后填写 BOT_TOKEN
pnpm dev                      # 开发模式，改代码自动重启
```

把 Bot 拉进群并**设为管理员**。Bot 默认开着隐私模式，不是管理员时只能收到命令，
看不到普通消息，反垃圾、关键词回复和 #笔记 都不会生效。

### 部署

正式部署推荐 Docker Compose（Bot + PostgreSQL）：

```bash
cp .env.example .env   # 填写 BOT_TOKEN、SUPERUSERS、POSTGRES_PASSWORD
docker compose up -d --build
```

也可以单个容器加 SQLite，或者直接用 Node.js 运行；用 PostgreSQL 和 Webhook 时可以同时运行多个实例。
反向代理、多实例、备份和升级见 [部署指南](docs/deploy.md)。

### 平台内置命令

| 命令 | 说明 | 权限 |
|---|---|---|
| `/help` | 当前聊天可用的命令 | 所有人 |
| `/plugins` | 插件列表和启用状态 | 所有人 |
| `/settings` | 按钮菜单：启用/停用插件、修改配置 | 管理员 |
| `/lang <语言>` | 设置当前聊天的语言（`/lang auto` 恢复自动；私聊默认跟随用户的 Telegram 语言） | 管理员 |
| `/enable <插件>` `/disable <插件>` | 在当前聊天启用或停用插件 | 管理员 |
| `/config <插件>` | 查看插件配置和说明 | 管理员 |
| `/set <插件> <配置项> <值>` | 修改当前聊天的配置，例如 `/set welcome deleteAfter 0` | 管理员 |
| `/setglobal <插件> <配置项> <值>` | 修改所有聊天的默认配置 | 平台超管 |

### 官方插件

| 插件 | 功能 | 主要命令 |
|---|---|---|
| `admin` | 封禁、踢出、禁言、警告（累计到上限自动处罚）。回复成员的消息或填写用户 ID 来指定对象 | `/ban` `/unban` `/kick` `/mute` `/unmute` `/warn` `/unwarn` `/warns`，时长写法如 `/mute 30m 原因` |
| `captcha` | 入群验证：新成员先禁言，点按钮或答算术题后解除，超时踢出。**默认关闭**，用 `/enable captcha` 开启 | 无，用 `/set captcha mode math` 等调整 |
| `antispam` | 刷屏禁言，可选过滤链接（支持域名白名单）和转发；管理员不受限制 | 用 `/set antispam blockLinks true` 等调整 |
| `welcome` | 入群欢迎语，可定时自动删除 | `/setwelcome` `/welcome` |
| `filters` | 消息包含关键词时自动回复 | `/filter` `/stop` `/filters` |
| `notes` | 保存常用回复，发 `#名称` 调取 | `/save` `/get` `/notes` `/clear` |
| `logger` | 把以上插件的管理操作记录到日志频道 | `/setlog` `/unsetlog` |
| `checkin` | 每日签到领积分，连续签到有奖励，群内排行（示例：插件自带数据表） | `/checkin` `/points` `/rank` |
| `support` | 私聊客服：用户私聊 Bot 的消息转到客服群，客服回复后发回给用户 | `/setsupport` `/block` `/unblock` |
| `webhook-relay` | 生成推送地址，外部系统 POST 消息到群里，支持 GitHub 事件（需要开启 HTTP 服务） | `/webhook new` `/webhook list` `/webhook del` |
| `rss` | 订阅 RSS / Atom，有新内容时推送 | `/rss add` `/rss list` `/rss del` |
| `channel-scheduler` | 在私聊里把消息定时发布到频道，支持每天、每周重复 | `/addchannel` `/schedule` `/queue` `/unschedule` |
| `ai-chat` | AI 对话：私聊直接聊，群里 @Bot 或回复 Bot 提问（需要配置 AI 服务） | `/ai` `/aireset` |
| `giveaway` | 抽奖：按钮参与，到点自动开奖，可提前开奖、取消、重抽 | `/giveaway 1d 3 奖品` `/giveaways` `/gend` `/gcancel` `/reroll` |
| `paid-group` | Stars 付费入群：按月订阅（到期自动移出）或一次性付费，付款后自动发入群链接 | `/paid` `/paidlink` `/mysubs` `/refund` |
| `federation` | 联合封禁：多个群组成联盟，一处封禁处处生效，支持联盟管理员和申诉 | `/newfed` `/joinfed` `/fban` `/funban` `/fedcheck` `/appeal` |

### AI 服务

在 `.env` 里配置后，`ai-chat` 插件和其他插件就能调用大模型。支持两种接入方式：

| `AI_PROVIDER` | 适用 | 必填 |
|---|---|---|
| `openai` | OpenAI 兼容接口：OpenAI、DeepSeek、通义千问、Kimi、智谱，以及本地的 Ollama、vLLM 等 | `AI_BASE_URL`、`AI_MODEL`，以及 `AI_API_KEY`（本地模型可不填） |
| `anthropic` | Claude 原生接口（官方 SDK），默认模型 `claude-opus-5-5` | `AI_API_KEY`，或者在部署机器上运行 `ant auth login` 登录 / 设置 `ANTHROPIC_API_KEY` |

例子：

```ini
# DeepSeek
AI_PROVIDER=openai
AI_BASE_URL=https://api.deepseek.com/v1
AI_API_KEY=sk-...
AI_MODEL=deepseek-chat

# Claude
AI_PROVIDER=anthropic
AI_API_KEY=sk-ant-...
AI_EFFORT=low        # 可选：闲聊用 low 更快更省
```

使用 Claude 时默认开启服务端 fallbacks：模型因内容安全拒答时，由 Anthropic 服务端自动换一个模型重新回答。通过第三方网关接入、网关不支持时，可以设 `AI_FALLBACKS=false` 关掉。

### HTTP 服务和 Webhook 模式

`webhook-relay` 这类需要接收外部请求的插件要开启 HTTP 服务。在 `.env` 里填写：

- `HTTP_PORT`：监听端口，例如 `8080`；`/healthz` 可用于健康检查。
- `PUBLIC_URL`：外部访问用的地址，例如 `https://bot.example.com`。通常在前面放一个反向代理（Caddy、Nginx）负责 HTTPS。
- `WEBHOOK=true`（可选）：改用 Webhook 接收 Telegram 的消息，需要 https 的 `PUBLIC_URL`。默认是长轮询，不需要公网地址。

插件的路由在 `/b/<Bot ID>/<插件 ID>/` 下面，Telegram 的 Webhook 地址是 `/tg/<Bot ID>`。

### Web 管理后台

填了 `HTTP_PORT` 和 `PUBLIC_URL` 后，`<PUBLIC_URL>/admin/` 就是管理后台（`ADMIN=false` 可以关闭）。第一次使用前构建页面：

```bash
pnpm build:admin
```

- **平台超管**（`SUPERUSERS`）能看到 Bot 所在的所有群和频道，可以修改全局配置、查看运行概览，并在概览页修改平台名称（后台页头、浏览器标题和登录页显示的名字，默认 TGP）。
- **群管理员**只能看到自己管理的群，可以开关插件、修改本群配置；权限和群里的 `/enable`、`/set` 一样。每次访问都会向 Telegram 确认身份，被撤掉管理员后就进不去了。
- 群组页还有两个标签：**数据**（插件提供的数据，如笔记、关键词回复、警告记录、联盟封禁、RSS 订阅，可以搜索和删除）和**操作日志**（封禁、禁言、警告等群管操作和后台的修改，保留 90 天；需要 SQLite 或 PostgreSQL 存储）。

两种登录方式：

1. 私聊 Bot 发送 `/admin`，点击它回复的链接。链接 5 分钟内有效、只能用一次。在群里发 `/admin` 会引导到私聊。
2. 用 Telegram 登录按钮。需要先在 @BotFather 里对 Bot 发送 `/setdomain`，填 `PUBLIC_URL` 的域名；不想用可以设 `ADMIN_LOGIN_WIDGET=false`。

群管理员看到哪些群：Bot 加入群或在群里收到消息时会记下这个群，并拉取一次管理员名单（之后每天刷新）。如果列表里没有你管理的群，在群里发一次 `/admin` 再刷新页面。

后台的会话保存在 Cookie 里（7 天有效，只在 https 下发送）。**请务必通过 https 访问**，通常在前面放 Caddy 或 Nginx。

开发后台页面不需要真实的 Bot：

```bash
pnpm mock:admin   # 模拟一个 Bot 和几个群，打开 http://localhost:8787/mock/login/boss 直接登录
pnpm dev:admin    # 另开终端：带热更新的页面，http://localhost:8787/mock/login/boss?to=http://localhost:5173
```

### 插件市场

第三方插件发布在 npm 上，带 `tgp-plugin` 关键词。在部署的机器上用命令行搜索和安装，**重启服务后生效**：

```bash
pnpm tgp search 天气               # 搜索
pnpm tgp info tgp-plugin-weather   # 查看信息
pnpm tgp add tgp-plugin-weather    # 安装（写入 apps/server/plugins.json）
pnpm tgp list                      # 列出已安装的插件
pnpm tgp remove tgp-plugin-weather # 卸载（插件的数据保留在数据库里）
```

- 安装前会检查包名、npm 上是否存在、是否带 `tgp-plugin` 关键词（没有的话需要加 `--force`），以及插件 ID 是否和已有插件冲突。
- 国内可以设置 `NPM_REGISTRY=https://registry.npmmirror.com`。
- Web 后台的“插件”页面（平台超管）可以查看已安装的插件、搜索插件市场并复制安装命令，但不能直接安装：安装第三方代码需要在服务器上操作。`ADMIN_MARKET=false` 可以关闭后台的搜索。
- **第三方插件以 Bot 的全部权限运行，请只安装你信任的插件。**

发布自己的插件见 [插件开发指南](docs/plugin-guide.md#发布到-npm)。

## 常用脚本

| 脚本 | 作用 |
|---|---|
| `pnpm dev` / `pnpm start` | 启动服务 |
| `pnpm build:admin` | 构建 Web 后台页面（apps/admin/dist） |
| `pnpm dev:admin` / `pnpm mock:admin` | 开发后台页面 / 不连 Telegram 的模拟接口 |
| `pnpm create-plugin <id>` | 生成插件模板并注册到 apps/server |
| `pnpm tgp search/add/remove/list` | 搜索和安装 npm 上的第三方插件（重启生效），见下文“插件市场” |
| `pnpm test` | 运行测试（不连 Telegram） |
| `pnpm test:pg` | 在 PGlite（WASM 版 PostgreSQL）上运行全部测试，较慢 |
| `pnpm build:packages` | 把 `@tgp/sdk`、`@tgp/core`、`@tgp/testing` 编译到各自的 dist，用于发布到 npm |
| `pnpm typecheck` | 类型检查（含后台页面） |
| `pnpm lint` / `pnpm format` | Biome 检查 / 自动格式化 |

## 仓库结构

```
packages/sdk      插件 SDK：definePlugin、类型、z（Zod）
packages/core     运行时：插件网关、权限、配置、存储、调度、发送队列、内置命令
packages/testing  插件测试工具：模拟 update、拦截 Bot API、假时钟
packages/cli      开发和部署工具：create-plugin 脚手架、tgp 插件市场命令
plugins/*         官方插件：admin、captcha、antispam、welcome、filters、notes、logger、checkin、support、webhook-relay、rss、channel-scheduler、ai-chat、giveaway、paid-group、federation
apps/server       部署入口；仓库自带插件的清单在 src/plugins.ts，npm 插件的清单在 plugins.json（pnpm tgp 维护）
apps/admin        Web 管理后台（Vue + Vite），构建后由 apps/server 在 /admin/ 提供
docs/             架构设计、插件开发指南、部署指南
```

- 写插件：[docs/plugin-guide.md](docs/plugin-guide.md)
- 架构设计和路线图：[docs/architecture.md](docs/architecture.md)
- 部署：[docs/deploy.md](docs/deploy.md)
- 参与贡献：[CONTRIBUTING.md](CONTRIBUTING.md)

## 许可证

[AGPL-3.0](LICENSE)。修改后的版本如果以网络服务的方式提供给他人使用，需要同样公开源代码。
