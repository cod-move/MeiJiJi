# syntax=docker/dockerfile:1
# 构建：docker build -t meijiji .
# 运行：docker run -d --env-file .env -v meijiji-data:/app/data meijiji

FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /app

# 安装全部依赖并构建 Web 后台
FROM base AS build
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
RUN pnpm build:admin
# 只保留运行需要的依赖（后台页面已经构建成静态文件，Vue、Vite 等不再需要）
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules plugins/*/node_modules \
  && pnpm install --frozen-lockfile --prod --filter @meijiji/server...

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app /app
RUN mkdir -p /app/data && chown node:node /app/data
USER node
# tsx 装在 apps/server 下，要从这里启动才能找到
WORKDIR /app/apps/server
VOLUME /app/data
EXPOSE 8080
# 开启了 HTTP 服务时检查 /healthz；没开 HTTP 时总是健康
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD node -e "const p=process.env.HTTP_PORT;if(!p)process.exit(0);fetch('http://127.0.0.1:'+p+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# 直接用 node 启动（不经过 pnpm），这样 docker stop 的 SIGTERM 能送到进程，平台会正常停止
CMD ["node", "--import", "tsx", "src/main.ts"]
