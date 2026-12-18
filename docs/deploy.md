# 部署指南

| 方式 | 数据库 | 适合 |
|---|---|---|
| [Docker Compose](#docker-composepostgresql推荐) | PostgreSQL | 正式部署（推荐） |
| [单个容器](#单个容器sqlite) | SQLite | 小群、个人使用 |
| [直接用 Node.js](#直接用-nodejs) | SQLite 或 PostgreSQL | 不想用 Docker |
| [多实例](#多实例) | PostgreSQL（必须） | 高可用、滚动升级 |

所有方式都读取同一套环境变量，说明见 [.env.example](../.env.example)。至少要填 `BOT_TOKEN` 和 `SUPERUSERS`。

## Docker Compose（PostgreSQL，推荐）

```bash
git clone <仓库地址> meijiji && cd meijiji
cp .env.example .env
# 编辑 .env：填写 BOT_TOKEN、SUPERUSERS，把 POSTGRES_PASSWORD 设成随机字符串
docker compose up -d --build
docker compose logs -f bot
```

[docker-compose.yml](../docker-compose.yml) 启动两个服务：

- `bot`：构建本仓库的镜像。`DATABASE` 会被设成 compose 里的 PostgreSQL，`.env` 里的 `DATABASE` 不起作用。
  HTTP 服务默认开在 8080 端口，只监听本机（`127.0.0.1:8080`），对外请放在[反向代理](#反向代理和-https)后面。
- `postgres`：PostgreSQL 17，数据在 `pg-data` 卷里。

第一次启动时平台会自动建表；之后升级时，平台和插件的数据库迁移也在启动时自动执行。

## 单个容器（SQLite）

```bash
docker build -t meijiji .
docker run -d --name meijiji --restart unless-stopped \
  --env-file .env -v meijiji-data:/app/data \
  -p 127.0.0.1:8080:8080 -e HTTP_PORT=8080 \
  meijiji
```

`.env` 里保持 `DATABASE=./data/tgp.db`，数据库文件在 `meijiji-data` 卷里（容器内 `/app/data/tgp.db`）。
不需要 HTTP 服务（没有后台、不用 Webhook 和 webhook-relay）时可以去掉 `-p` 和 `-e HTTP_PORT`。

SQLite 只能单实例运行。以后要换成 PostgreSQL，目前没有自动迁移数据的工具。

## 直接用 Node.js

需要 Node.js 22.13+ 和 pnpm 10。

```bash
pnpm install --frozen-lockfile
pnpm build:admin   # 用后台才需要
pnpm start
```

`pnpm start` 等于在 `apps/server` 下运行 `node --import tsx src/main.ts`。用 systemd 等进程管理器时，建议直接运行这条命令（不经过 pnpm），这样停止服务时进程能收到 SIGTERM、正常退出：

```ini
# /etc/systemd/system/meijiji.service
[Service]
WorkingDirectory=/opt/meijiji/apps/server
ExecStart=/usr/bin/node --import tsx src/main.ts
Restart=always
User=meijiji

[Install]
WantedBy=multi-user.target
```

`.env` 放在仓库根目录（`/opt/meijiji/.env`），平台启动时会读取它。

## 反向代理和 https

Web 后台、Webhook 模式和 webhook-relay 插件都需要从外网访问 HTTP 服务。后台的登录 Cookie 只在 https 下发送，所以一定要用 https。

用 [Caddy](https://caddyserver.com) 最简单，它会自动申请证书：

```
# /etc/caddy/Caddyfile
bot.example.com {
	reverse_proxy 127.0.0.1:8080
}
```

然后在 `.env` 里填写：

```ini
HTTP_PORT=8080
PUBLIC_URL=https://bot.example.com
# 可选：用 Webhook 代替长轮询（多实例部署必须开启）
WEBHOOK=true
```

| 路径 | 作用 |
|---|---|
| `/admin/` | Web 管理后台 |
| `/tg/<Bot ID>` | Telegram 的 Webhook（`WEBHOOK=true` 时） |
| `/b/<Bot ID>/<插件 ID>/…` | 插件的路由，例如 webhook-relay 的推送地址 |
| `/healthz` | 健康检查，Docker 镜像自带的 HEALTHCHECK 就用它 |

Webhook 请求带有由 `BOT_TOKEN` 推导出的密钥头，平台会校验它，不用在代理上另外限制来源。
用 Telegram 登录按钮时，还要在 @BotFather 里对 Bot 发送 `/setdomain`，填 `PUBLIC_URL` 的域名。

## 多实例

同一个 Bot 可以同时运行多个实例，一个挂了其他的继续工作，升级时也可以逐个重启。条件：

1. **用 PostgreSQL**，所有实例连同一个数据库。
2. **开启 Webhook**（`WEBHOOK=true`），由负载均衡把请求分给各个实例。长轮询同一时间只允许一个连接，多个实例会互相顶掉（Telegram 返回 409）。
3. 所有实例用同样的配置和同样的插件版本。

平台在多实例下的行为：

- 启动时的建表、数据库迁移、插件的 `onInstall` / `onUpgrade` 只由一个实例执行（PostgreSQL 咨询锁），其他实例等它完成。
- 定时任务（cron）每次只在一个实例上运行；延迟任务由各实例从数据库里领取，每个任务只会执行一次。
- 插件的开关、配置、群语言等缓存，通过 PostgreSQL 的 LISTEN/NOTIFY 通知其他实例失效。
- 限流和防刷屏的计数、后台的登录会话都存在数据库里，各实例共享。

用 compose 在一台机器上跑多个实例的例子（`docker-compose.override.yml`）：

```yaml
services:
  bot:
    environment:
      WEBHOOK: 'true'
    deploy:
      replicas: 3
    ports: !reset []
  caddy:
    image: caddy:2
    restart: unless-stopped
    ports: ['80:80', '443:443']
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile
      - caddy-data:/data
volumes:
  caddy-data:
```

```
# Caddyfile：compose 的服务名 bot 会解析到所有副本
bot.example.com {
	reverse_proxy bot:8080 {
		lb_policy round_robin
		health_uri /healthz
	}
}
```

已知的限制：

- **同一个群的消息不保证按顺序处理。** 单实例时同一个群的 update 按顺序处理；多实例时两条消息可能同时落到不同实例上。
- **发送限速是每个实例各算各的。** Telegram 对每个群每分钟的发送条数有限制，多个实例同时往一个群发消息更容易触发 429；平台会按 Telegram 返回的等待时间自动重试。
- 群管理员名单的缓存（5 分钟）和联合封禁的“已同步”缓存（10 分钟）是每个实例各自的，撤掉管理员后最多要等这么久才在所有实例上生效。
- 防刷屏用固定时间窗口计数，在窗口交界处可能放过略多于设定值的消息。
- 实例在领取延迟任务之后、执行完之前崩溃，这个任务会丢失（只会少执行，不会重复执行）。
- 每个实例都会占用 `DATABASE_POOL_SIZE`（默认 10）个数据库连接，外加一个用于 LISTEN 的连接。实例多时注意 PostgreSQL 的 `max_connections`（默认 100）。

## 安装 npm 上的插件

`pnpm meijiji add` 会修改 `apps/server/package.json`、`pnpm-lock.yaml` 和 `apps/server/plugins.json`。用 Docker 部署时，在宿主机的仓库目录里执行，然后重新构建镜像：

```bash
pnpm install          # 宿主机需要 Node.js 和 pnpm
pnpm meijiji add meijiji-plugin-weather
docker compose up -d --build
```

## 备份

PostgreSQL：

```bash
docker compose exec -T postgres pg_dump -U tgp -Fc tgp > meijiji-$(date +%F).dump
# 恢复到空数据库
docker compose exec -T postgres pg_restore -U tgp -d tgp --clean --if-exists < meijiji-2026-12-17.dump
```

SQLite：停止服务后复制数据库文件（连同同目录下的 `-wal`、`-shm` 文件）。不停服务直接复制，可能拿到不完整的数据。

```bash
docker stop meijiji
docker run --rm -v meijiji-data:/data -v "$PWD":/backup busybox tar czf /backup/meijiji-data.tgz -C /data .
docker start meijiji
```

## 升级

```bash
git pull
docker compose up -d --build
```

数据库迁移在启动时自动执行。迁移只会向前，升级前请先备份。多实例部署可以逐个替换实例：新版本实例启动时会先完成迁移，旧实例在此期间继续工作，前提是这次升级的迁移兼容旧版本；不确定时先停掉所有实例再升级。

## 日志和排错

- 日志输出到标准输出，`LOG_LEVEL=debug` 会输出更详细的信息（插件加载、任务执行等）。插件出错时会记录插件 ID 和错误堆栈。
- 启动时会打印使用的存储（SQLite 还是 PostgreSQL）、加载的插件和运行模式。
- 提示 `409 Conflict`：同一个 Bot 有两个进程在用长轮询，可能是旧进程没退出，或者多实例没有开启 Webhook。
- Webhook 收不到消息：检查 `PUBLIC_URL` 是否能从外网用 https 访问，反向代理是否把 `/tg/` 转发给了 Bot。
