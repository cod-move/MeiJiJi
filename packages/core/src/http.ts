import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { HttpHandler, HttpMethod } from '@meijiji/sdk'
import type { CoreLogger } from './logger.ts'

/** 请求体上限：1 MiB，够用于 Webhook 推送 */
export const MAX_BODY_BYTES = 1024 * 1024

interface Route {
  method: HttpMethod
  /** 路径按 / 切分后的各段；以 : 开头的是参数，最后一段以 * 开头时匹配剩下的所有路径 */
  segments: string[]
  wildcard: boolean
  handler: HttpHandler
  owner: string
  /** 这个路由允许的请求体大小，默认 MAX_BODY_BYTES */
  maxBody: number
}

const splitPath = (path: string) => path.split('/').filter(Boolean)

/**
 * 平台内的 HTTP 路由，基于 Web 标准的 Request / Response。
 * 不依赖网络：测试时直接调用 handle()，正式运行时由 HttpServer 把 Node 的请求转换过来。
 */
export class HttpRouter {
  private readonly routes: Route[] = []

  constructor(private readonly logger: CoreLogger) {}

  /**
   * 注册路由；path 形如 /b/123/rss/hook/:token。同一个方法和路径只能注册一次。
   * 最后一段写成 *name（例如 /admin/*path）时匹配这个前缀下的所有路径，参数是剩下的部分；
   * 精确的路由总是优先于通配路由。
   */
  add(
    method: HttpMethod,
    path: string,
    handler: HttpHandler,
    owner: string,
    options: { maxBody?: number } = {},
  ): void {
    if (!path.startsWith('/')) throw new Error(`路由路径必须以 / 开头：${path}`)
    const segments = splitPath(path)
    const wildcard = segments.at(-1)?.startsWith('*') ?? false
    if (segments.slice(0, -1).some((s) => s.startsWith('*'))) throw new Error(`* 只能用在最后一段：${path}`)
    const clash = this.routes.find(
      (r) =>
        r.method === method &&
        r.wildcard === wildcard &&
        r.segments.length === segments.length &&
        r.segments.every((s, i) => s.startsWith(':') || segments[i]?.startsWith(':') || s === segments[i]),
    )
    if (clash) throw new Error(`路由冲突：${method} ${path}（已被 ${clash.owner} 注册）`)
    this.routes.push({
      method,
      segments,
      wildcard,
      handler,
      owner,
      maxBody: options.maxBody ?? MAX_BODY_BYTES,
    })
    // 精确路由在前；通配路由按前缀长度从长到短
    this.routes.sort(
      (a, b) =>
        Number(a.wildcard) - Number(b.wildcard) || (a.wildcard ? b.segments.length - a.segments.length : 0),
    )
  }

  /** 某个请求允许的请求体大小（读取请求体之前用） */
  bodyLimit(method: string, pathname: string): number {
    const parts = splitPath(pathname)
    const route = this.routes.find(
      (r) => r.method === method && (r.wildcard ? matchPrefix(r.segments, parts) : match(r.segments, parts)),
    )
    return route?.maxBody ?? MAX_BODY_BYTES
  }

  async handle(req: Request): Promise<Response> {
    const url = new URL(req.url)
    const method = (req.method === 'HEAD' ? 'GET' : req.method) as HttpMethod
    if (url.pathname === '/healthz') return new Response('ok')

    const parts = splitPath(url.pathname)
    let pathMatched = false
    for (const route of this.routes) {
      const params = route.wildcard ? matchPrefix(route.segments, parts) : match(route.segments, parts)
      if (!params) continue
      pathMatched = true
      if (route.method !== method) continue
      try {
        return await route.handler(req, params)
      } catch (err) {
        this.logger.error(`${route.owner} 处理 ${req.method} ${url.pathname} 时出错`, err)
        return Response.json({ ok: false, error: 'internal error' }, { status: 500 })
      }
    }
    return Response.json(
      { ok: false, error: pathMatched ? 'method not allowed' : 'not found' },
      { status: pathMatched ? 405 : 404 },
    )
  }
}

function match(segments: string[], parts: string[]): Record<string, string> | null {
  if (segments.length !== parts.length) return null
  const params: Record<string, string> = {}
  for (const [i, seg] of segments.entries()) {
    const part = parts[i] as string
    if (seg.startsWith(':')) {
      try {
        params[seg.slice(1)] = decodeURIComponent(part)
      } catch {
        return null
      }
    } else if (seg !== part) return null
  }
  return params
}

function matchPrefix(segments: string[], parts: string[]): Record<string, string> | null {
  const prefix = segments.slice(0, -1)
  if (parts.length < prefix.length) return null
  const params = match(prefix, parts.slice(0, prefix.length))
  if (!params) return null
  const rest = parts.slice(prefix.length)
  try {
    params[(segments.at(-1) as string).slice(1)] = rest.map(decodeURIComponent).join('/')
  } catch {
    return null
  }
  return params
}

/** 把 HttpRouter 挂到 Node 的 http 服务上 */
export class HttpServer {
  private server?: Server

  constructor(
    private readonly router: HttpRouter,
    private readonly logger: CoreLogger,
  ) {}

  async listen(port: number, host = '0.0.0.0'): Promise<void> {
    const server = createServer((req, res) => void this.onRequest(req, res))
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    this.server = server
    this.logger.info(`HTTP 服务已启动：http://${host}:${port}`)
  }

  /** 实际监听的端口（listen 时传 0 会随机分配） */
  get port(): number | undefined {
    const address = this.server?.address()
    return typeof address === 'object' && address ? address.port : undefined
  }

  async close(): Promise<void> {
    const server = this.server
    this.server = undefined
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  }

  private async onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const limit = this.router.bodyLimit(
        req.method ?? 'GET',
        new URL(req.url ?? '/', 'http://localhost').pathname,
      )
      const declared = Number(req.headers['content-length'] ?? 0)
      if (declared > limit)
        return send(res, Response.json({ ok: false, error: 'too large' }, { status: 413 }))

      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req as AsyncIterable<Buffer>) {
        size += chunk.length
        if (size > limit) {
          return send(res, Response.json({ ok: false, error: 'too large' }, { status: 413 }))
        }
        chunks.push(chunk)
      }

      const headers = new Headers()
      for (const [name, value] of Object.entries(req.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
      }
      const method = req.method ?? 'GET'
      const request = new Request(new URL(req.url ?? '/', 'http://localhost'), {
        method,
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : Buffer.concat(chunks),
      })
      await send(res, await this.router.handle(request))
    } catch (err) {
      this.logger.error('处理 HTTP 请求失败', err)
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }
  }
}

async function send(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string> = {}
  response.headers.forEach((value, name) => {
    headers[name] = value
  })
  res.writeHead(response.status, headers)
  res.end(Buffer.from(await response.arrayBuffer()))
}
