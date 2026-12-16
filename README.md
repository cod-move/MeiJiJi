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

把 Bot 拉进群并设为管理员（自动删除欢迎语需要“删除消息”权限），然后试试：

| 命令 | 说明 | 权限 |
|---|---|---|
| `/help` | 当前聊天可用的命令 | 所有人 |
| `/plugins` | 插件列表和启用状态 | 所有人 |
| `/enable <插件>` `/disable <插件>` | 在当前聊天启用或停用插件 | 管理员 |
| `/config <插件>` | 查看插件配置和说明 | 管理员 |
| `/set <插件> <配置项> <值>` | 修改当前聊天的配置，例如 `/set welcome deleteAfter 0` | 管理员 |
| `/setglobal <插件> <配置项> <值>` | 修改所有聊天的默认配置 | 平台超管 |
| `/setwelcome <内容>` `/welcome` | 设置、预览欢迎语（welcome 插件） | 管理员 / 所有人 |

## 常用脚本

| 脚本 | 作用 |
|---|---|
| `pnpm dev` / `pnpm start` | 启动服务 |
| `pnpm test` | 运行测试（不连 Telegram） |
| `pnpm typecheck` | 类型检查 |
| `pnpm lint` / `pnpm format` | Biome 检查 / 自动格式化 |

## 仓库结构

```
packages/sdk      插件 SDK：definePlugin、类型、z（Zod）
packages/core     运行时：插件网关、权限、配置、存储、调度、发送队列、内置命令
packages/testing  插件测试工具：模拟 update、拦截 Bot API、假时钟
plugins/welcome   示例插件：入群欢迎
apps/server       部署入口，插件清单在 apps/server/src/plugins.ts
docs/             架构设计、插件开发指南
```

- 写插件：[docs/plugin-guide.md](docs/plugin-guide.md)
- 架构设计和路线图：[docs/architecture.md](docs/architecture.md)
