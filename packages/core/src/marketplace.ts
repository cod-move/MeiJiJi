import type { AnyPlugin } from '@meijiji/sdk'

/** 第三方插件在 npm 上必须带的关键词，插件市场按它搜索 */
export const PLUGIN_KEYWORD = 'meijiji-plugin'
export const DEFAULT_REGISTRY = 'https://registry.npmjs.org'

/** apps/server/plugins.json 里的一项：从 npm 安装的插件 */
export interface PluginPackage {
  /** npm 包名，例如 meijiji-plugin-foo 或 @scope/meijiji-plugin-foo */
  name: string
  /** 安装时的版本（仅用于显示） */
  version?: string
}

export interface MarketItem {
  name: string
  version: string
  description: string
  keywords: string[]
  /** 最近发布时间（ISO 字符串） */
  date?: string
  publisher?: string
  links: { npm?: string; homepage?: string; repository?: string }
}

export interface MarketSearchResult {
  total: number
  items: MarketItem[]
}

export interface PackageInfo {
  name: string
  version: string
  description: string
  keywords: string[]
  license?: string
  homepage?: string
  /** package.json 里的 "meijiji": { "id": "..." } */
  pluginId?: string
}

type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> },
) => Promise<Response>

const NAME_PATTERN = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/
/** 版本范围只允许常见写法，避免把奇怪的字符传给命令行 */
const VERSION_PATTERN = /^[0-9A-Za-z.+\-^~*]{1,64}$/

/** 是否是合法的 npm 包名 */
export function isValidPackageName(name: string): boolean {
  return name.length > 0 && name.length <= 214 && NAME_PATTERN.test(name)
}

/** 解析 name@version 写法（包括 @scope/name@version） */
export function parsePackageSpec(spec: string): { name: string; version?: string } | null {
  const at = spec.lastIndexOf('@')
  const [name, version] = at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : [spec, undefined]
  if (!isValidPackageName(name)) return null
  if (version !== undefined && !VERSION_PATTERN.test(version)) return null
  return version === undefined ? { name } : { name, version }
}

/** 包在 registry 上的地址；scoped 包的斜杠要转义 */
export function packageUrl(registry: string, name: string): string {
  return `${registry.replace(/\/+$/, '')}/${name.replace('/', '%2f')}`
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

async function getJson(fetchFn: FetchLike, url: string, timeoutMs: number): Promise<unknown> {
  const res = await fetchFn(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: 'application/json' },
  })
  if (res.status === 404) return undefined
  if (!res.ok) throw new Error(`npm registry 返回 ${res.status}`)
  return res.json()
}

/** 在 npm 上搜索带 meijiji-plugin 关键词的包 */
export async function searchPlugins(
  options: {
    query?: string
    from?: number
    size?: number
    registry?: string
    fetch?: FetchLike
    timeoutMs?: number
  } = {},
): Promise<MarketSearchResult> {
  const registry = (options.registry ?? DEFAULT_REGISTRY).replace(/\/+$/, '')
  const text = `keywords:${PLUGIN_KEYWORD} ${(options.query ?? '').trim()}`.trim()
  const params = new URLSearchParams({
    text,
    size: String(Math.min(Math.max(options.size ?? 20, 1), 100)),
    from: String(Math.max(options.from ?? 0, 0)),
  })
  const data = (await getJson(
    options.fetch ?? fetch,
    `${registry}/-/v1/search?${params}`,
    options.timeoutMs ?? 10_000,
  )) as { total?: unknown; objects?: unknown } | undefined
  const objects = Array.isArray(data?.objects) ? data.objects : []
  const items: MarketItem[] = []
  for (const obj of objects) {
    const pkg = (obj as { package?: Record<string, unknown> }).package
    const name = str(pkg?.name)
    if (!pkg || !name || !isValidPackageName(name)) continue
    const links = (pkg.links ?? {}) as Record<string, unknown>
    const publisher = (pkg.publisher ?? {}) as Record<string, unknown>
    items.push({
      name,
      version: str(pkg.version) ?? '',
      description: str(pkg.description) ?? '',
      keywords: strings(pkg.keywords),
      date: str(pkg.date),
      publisher: str(publisher.username),
      links: { npm: str(links.npm), homepage: str(links.homepage), repository: str(links.repository) },
    })
  }
  return { total: typeof data?.total === 'number' ? data.total : items.length, items }
}

/** 读取 npm 上某个包（最新版或指定版本/标签）的信息；包不存在返回 undefined */
export async function fetchPackageInfo(
  name: string,
  options: { version?: string; registry?: string; fetch?: FetchLike; timeoutMs?: number } = {},
): Promise<PackageInfo | undefined> {
  if (!isValidPackageName(name)) throw new Error(`包名不合法：${name}`)
  const data = (await getJson(
    options.fetch ?? fetch,
    packageUrl(options.registry ?? DEFAULT_REGISTRY, name),
    options.timeoutMs ?? 10_000,
  )) as Record<string, unknown> | undefined
  if (!data) return undefined
  const tags = (data['dist-tags'] ?? {}) as Record<string, unknown>
  const versions = (data.versions ?? {}) as Record<string, Record<string, unknown>>
  const wanted = options.version ?? 'latest'
  const version = str(tags[wanted]) ?? (versions[wanted] ? wanted : undefined)
  if (!version) return undefined
  const manifest = versions[version] ?? {}
  const meta = (manifest.meijiji ?? {}) as Record<string, unknown>
  return {
    name,
    version,
    description: str(manifest.description) ?? str(data.description) ?? '',
    keywords: strings(manifest.keywords),
    license: str(manifest.license),
    homepage: str(manifest.homepage),
    pluginId: str(meta.id),
  }
}

/** 粗略判断一个模块导出的是不是插件定义 */
export function isPluginDefinition(value: unknown): value is AnyPlugin {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return typeof v.id === 'string' && typeof v.version === 'string' && typeof v.setup === 'function'
}

/** 读取 plugins.json 的内容（容错：字符串项也接受） */
export function parsePluginManifest(json: unknown): PluginPackage[] {
  const list = (json as { plugins?: unknown } | null)?.plugins
  if (list === undefined) return []
  if (!Array.isArray(list)) throw new Error('plugins.json 格式不对：plugins 应该是数组')
  return list.map((item) => {
    const entry: PluginPackage = typeof item === 'string' ? { name: item } : (item as PluginPackage)
    if (!entry || typeof entry.name !== 'string' || !isValidPackageName(entry.name)) {
      throw new Error(`plugins.json 里的包名不合法：${JSON.stringify(item)}`)
    }
    return entry.version === undefined
      ? { name: entry.name }
      : { name: entry.name, version: String(entry.version) }
  })
}

export interface LoadedPluginPackage extends PluginPackage {
  plugin: AnyPlugin
}

/**
 * 加载从 npm 安装的插件。importer 负责按包名 import（由调用方提供，
 * 这样模块解析从调用方所在的包开始，例如 apps/server）。
 */
export async function loadPluginPackages(
  packages: readonly PluginPackage[],
  importer: (name: string) => Promise<unknown>,
): Promise<LoadedPluginPackage[]> {
  const loaded: LoadedPluginPackage[] = []
  for (const pkg of packages) {
    let mod: unknown
    try {
      mod = await importer(pkg.name)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw new Error(`加载插件包 ${pkg.name} 失败：${message}（是否已执行 pnpm meijiji add ${pkg.name}？）`)
    }
    const m = mod as { default?: unknown; plugin?: unknown }
    const plugin = [m?.default, (m?.default as { default?: unknown } | undefined)?.default, m?.plugin].find(
      isPluginDefinition,
    )
    if (!plugin) throw new Error(`插件包 ${pkg.name} 没有导出插件（应该 export default definePlugin(...)）`)
    loaded.push({ ...pkg, plugin })
  }
  return loaded
}
