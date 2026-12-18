# Web 管理后台

Vue 3 + Vite 写的管理后台。构建出的 `dist/` 由 `@meijiji/server` 在 `<PUBLIC_URL>/admin/` 提供，接口在 `packages/core/src/admin`。

```bash
pnpm build:admin   # 构建到 apps/admin/dist
pnpm mock:admin    # 模拟一个 Bot 和三个群，在 http://localhost:8787 提供接口和构建好的页面
pnpm dev:admin     # 带热更新的开发服务器 http://localhost:5173/admin/，接口转给 8787 端口
```

模拟服务的登录地址：

- `http://localhost:8787/mock/login/boss`：平台超管，能看到所有群、全局配置和概览
- `http://localhost:8787/mock/login/alice`：只管理「技术交流群」的群管理员
- 配合 `pnpm dev:admin` 时加上 `?to=http://localhost:5173`

要连本地真实运行的平台（`pnpm dev`，需要开启 HTTP 服务），设置 `MEIJIJI_ADMIN_API=http://localhost:<HTTP_PORT>` 后再运行 `pnpm dev:admin`。

## 目录

```
src/api.ts        接口类型和调用
src/session.ts    登录状态、Bot 列表
src/router.ts     路由（# 模式，登录令牌不会发到服务器日志里）
src/i18n.ts       中文、英文界面文字
src/views/        登录、群组列表、插件和配置、概览
src/components/   配置表单（按插件的 JSON Schema 生成）
scripts/          模拟服务
```

类型检查用 `vue-tsc`（这个包单独固定了 TypeScript 6，因为 vue-tsc 还不支持 TypeScript 7）。
