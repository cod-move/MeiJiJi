import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'

/** 内网、回环、链路本地等不应该被插件代为访问的地址段 */
const PRIVATE = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  PRIVATE.addSubnet(net, prefix, 'ipv4')
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['64:ff9b::', 96],
] as const) {
  PRIVATE.addSubnet(net, prefix, 'ipv6')
}

/** 是否是公网地址。IPv4 映射的 IPv6 地址（::ffff:10.0.0.1）按 IPv4 判断 */
export function isPublicAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1]
  const address = mapped ?? ip
  const family = isIP(address)
  if (family === 0) return false
  return !PRIVATE.check(address, family === 4 ? 'ipv4' : 'ipv6')
}

export class FetchError extends Error {
  override name = 'FetchError'
}

export interface FetchPublicOptions {
  headers?: Record<string, string>
  /** 超时，默认 15 秒 */
  timeoutMs?: number
  /** 响应体上限，默认 2 MiB */
  maxBytes?: number
  /** 最多跟随几次重定向，默认 3 */
  maxRedirects?: number
}

export interface FetchedText {
  status: number
  headers: Headers
  /** 最终地址（跟随重定向之后） */
  url: string
  text: string
}

/**
 * 代用户访问外部网址（RSS、链接预览等）时请用它代替 fetch：
 * 只允许 http/https，拒绝解析到内网地址的域名（防止有人借 Bot 访问服务器内网），
 * 每次重定向都重新检查，并限制超时和响应大小。
 * 注意：检查和连接之间域名解析结果仍可能变化（DNS rebinding），对安全要求更高时请配合出站防火墙。
 */
export async function fetchPublic(input: string, options: FetchPublicOptions = {}): Promise<FetchedText> {
  const { timeoutMs = 15_000, maxBytes = 2 * 1024 * 1024, maxRedirects = 3 } = options
  const signal = AbortSignal.timeout(timeoutMs)
  let url = input

  for (let redirects = 0; ; redirects++) {
    await assertPublicUrl(url)
    let res: Response
    try {
      res = await fetch(url, { headers: options.headers, redirect: 'manual', signal })
    } catch (err) {
      const reason = signal.aborted ? '请求超时' : err instanceof Error ? err.message : String(err)
      throw new FetchError(`无法访问 ${url}：${reason}`, { cause: err })
    }

    if (res.status >= 300 && res.status < 400 && res.headers.has('location')) {
      await res.body?.cancel()
      if (redirects >= maxRedirects) throw new FetchError(`重定向次数过多：${input}`)
      url = new URL(res.headers.get('location') as string, url).toString()
      continue
    }
    return { status: res.status, headers: res.headers, url, text: await readLimited(res, maxBytes) }
  }
}

async function assertPublicUrl(url: string): Promise<void> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new FetchError(`网址格式不对：${url}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new FetchError(`只支持 http 和 https 网址：${url}`)
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(host) ? [host] : await resolveHost(host)
  if (addresses.length === 0 || !addresses.every(isPublicAddress)) {
    throw new FetchError(`不允许访问内网地址：${parsed.hostname}`)
  }
}

async function resolveHost(host: string): Promise<string[]> {
  try {
    return (await lookup(host, { all: true })).map((a) => a.address)
  } catch (err) {
    throw new FetchError(`无法解析域名：${host}`, { cause: err })
  }
}

async function readLimited(res: Response, maxBytes: number): Promise<string> {
  if (Number(res.headers.get('content-length') ?? 0) > maxBytes) {
    await res.body?.cancel()
    throw new FetchError(`响应太大（超过 ${Math.round(maxBytes / 1024)} KB）`)
  }
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      throw new FetchError(`响应太大（超过 ${Math.round(maxBytes / 1024)} KB）`)
    }
    chunks.push(value)
  }
  const charset = /charset=["']?([\w-]+)/i.exec(res.headers.get('content-type') ?? '')?.[1]
  const body = Buffer.concat(chunks)
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(body)
  } catch {
    return new TextDecoder().decode(body) // 不认识的编码按 UTF-8 处理
  }
}
