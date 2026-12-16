# 插件开发指南

## 1. 新建插件

复制 `plugins/welcome` 改名即可。一个插件包至少包含：

```
plugins/my-plugin/
  package.json     name、"keywords": ["tgp-plugin"]、依赖 @tgp/sdk
  src/index.ts     export default definePlugin({...})
  test/*.test.ts   用 @tgp/testing 写测试
```

然后在 `apps/server/package.json` 加依赖、在 `apps/server/src/plugins.ts` 里加入插件数组，运行 `pnpm install`。

## 2. 最小插件

```ts
import { definePlugin, z } from '@tgp/sdk'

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
| `kv` | `kv.global` / `kv.chat(id)` / `kv.user(id)`，各有 `get` / `set(key, value, { ttl })` / `delete`；值需要能被 JSON 序列化，数据按插件隔离 |
| `schedule` | `handle(name, fn)` 注册处理函数；`after(ms, name, payload)` / `at(time, name, payload)` 添加持久化延时任务；`cron('0 8 * * *', fn)` 周期任务 |
| `events` | `emit(name, payload)` / `on(name, fn)`，同一个 Bot 内插件之间通信 |
| `send` | `send.message(chatId, text)`、`send.enqueue(chatId, api => ...)`：走限流队列，用于主动推送和广播 |
| `api` | 直接调用 Bot API（不排队） |
| `logger` | 带插件前缀的日志 |

在处理函数里还可以用 `ctx.tgp.getRole()` / `ctx.tgp.hasRole('admin')` 判断发送者的角色。

## 5. 测试

```ts
import { createTestBot } from '@tgp/testing'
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

`t.calls` 记录了所有 Bot API 调用（方法名和参数），可以直接断言。
