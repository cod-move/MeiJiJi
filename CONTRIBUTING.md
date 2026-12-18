# 参与贡献

欢迎提交 Issue 和 Pull Request。提交前请先读完这一页。

## 准备环境

需要 Node.js 22.13+ 和 pnpm 10。

```bash
pnpm install
pnpm test        # 不连 Telegram，几十秒跑完
```

开发 Bot 本身需要一个测试用的 Bot（在 @BotFather 创建），把 token 写进 `.env`，`pnpm dev` 启动。
开发后台页面不需要 Bot：`pnpm mock:admin` 加 `pnpm dev:admin`，见 README。

## 提交前检查

```bash
pnpm lint        # Biome；pnpm format 自动修复格式
pnpm typecheck   # 包括后台页面的 vue-tsc
pnpm test
```

改了存储、SQL 或者插件的数据表时，再跑一遍 PostgreSQL 的测试（用 PGlite，不需要安装数据库，比较慢）：

```bash
pnpm test:pg
```

CI 会跑以上全部检查，另外还会用真实的 PostgreSQL 跑 `packages/core/test/postgres-driver.test.ts`，并构建 Docker 镜像。

## 代码约定

- TypeScript 严格模式，代码风格以 Biome 为准。
- 包内的相对导入写 `.ts` 扩展名（`import { x } from './kv.ts'`），发布时 tsc 会改写成 `.js`。
- 面向用户的文字（Bot 回复、后台页面）放进多语言文本，中文和英文都要有。
- 时间用平台的时钟（插件里是 `now()`），不要直接用 `Date.now()`，否则测试里的假时钟控制不了。
- SQL 要同时能在 SQLite 和 PostgreSQL 上运行，规则见 [插件开发指南](docs/plugin-guide.md#数据库)。
- 新功能和修复都要有测试。插件用 `@meijiji/testing` 写测试，不需要连 Telegram。
- 不要在代码、测试和提交里放真实的 Bot token、用户 ID 或群 ID。

## 新增官方插件

```bash
pnpm create-plugin my-plugin --name 名称 --description "一句话说明"
```

官方插件应该是大多数群都用得上的功能。比较小众的功能建议发布成独立的 npm 插件（带 `meijiji-plugin` 关键词），见[发布到 npm](docs/plugin-guide.md#发布到-npm)。

## Pull Request

- 一个 PR 只做一件事，标题说明改了什么。
- 改了行为的，同时更新 README 或 `docs/` 里的文档。
- 数据库迁移只能新增，不要修改已经发布的迁移。

## 发布 npm 包（维护者）

发布到 npm 的是 `@meijiji/sdk`、`@meijiji/core`、`@meijiji/testing`。三个包的版本号一起改，然后：

```bash
pnpm build:packages   # 按依赖顺序编译到各自的 dist
pnpm -r --filter @meijiji/sdk --filter @meijiji/core --filter @meijiji/testing publish
```

pnpm 发布时会把 `workspace:*` 换成实际版本号，并用 `publishConfig.exports` 把入口换成 `dist`。
工作区里的其他包（`apps/*`、`plugins/*`、`@meijiji/cli`）不发布。

## 许可证

本项目使用 [AGPL-3.0](LICENSE) 许可证。提交代码即表示你同意以该许可证发布你的贡献。
