import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import type { HttpHandler } from '@meijiji/sdk'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

/** 后台页面的内容安全策略：只允许加载自己的脚本和 Telegram 登录按钮 */
export const ADMIN_CSP = [
  "default-src 'self'",
  "script-src 'self' https://telegram.org",
  'frame-src https://oauth.telegram.org',
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

const notFound = () => new Response('not found', { status: 404 })

const notBuilt = () =>
  new Response(
    `<!doctype html><meta charset="utf-8"><title>MeiJiJi Admin</title>
<p>后台页面还没有构建。在项目根目录运行 <code>pnpm build:admin</code>，然后重启服务。</p>
<p>The admin UI has not been built. Run <code>pnpm build:admin</code> in the project root and restart.</p>`,
    { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  )

/** 提供后台页面的静态文件（apps/admin 构建出的目录）；dir 为空时提示先构建 */
export function staticHandler(dir: string | undefined): HttpHandler {
  const root = dir ? resolve(dir) : undefined
  return async (req, params) => {
    if (new URL(req.url).pathname === '/admin') {
      return new Response(null, { status: 301, headers: { location: '/admin/' } })
    }
    if (!root) return notBuilt()
    const segments = (params.path ?? '').split('/').filter(Boolean)
    if (segments.some((s) => s === '.' || s === '..' || s.includes('\\') || s.includes('\0')))
      return notFound()
    let file = resolve(root, ...segments)
    if (file !== root && !file.startsWith(root + sep)) return notFound()

    let info = await stat(file).catch(() => undefined)
    if (info?.isDirectory()) {
      file = resolve(file, 'index.html')
      info = await stat(file).catch(() => undefined)
    }
    if (!info?.isFile()) {
      if (extname(file)) return notFound()
      // 没有扩展名的路径交给前端路由
      file = resolve(root, 'index.html')
      info = await stat(file).catch(() => undefined)
      if (!info?.isFile()) return notBuilt()
    }

    const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'
    const headers: Record<string, string> = {
      'content-type': type,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      // 带哈希的构建产物可以长期缓存；其他文件每次都向服务器确认
      'cache-control': segments[0] === 'assets' ? 'public, max-age=31536000, immutable' : 'no-cache',
    }
    if (type.startsWith('text/html')) headers['content-security-policy'] = ADMIN_CSP
    return new Response(await readFile(file), { headers })
  }
}
