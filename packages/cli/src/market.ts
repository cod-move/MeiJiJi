import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  DEFAULT_REGISTRY,
  fetchPackageInfo,
  type MarketSearchResult,
  type PackageInfo,
  PLUGIN_KEYWORD,
  type PluginPackage,
  parsePackageSpec,
  parsePluginManifest,
  searchPlugins,
} from '@meijiji/core'

/** 从 npm 安装的插件清单，服务器启动时读取 */
export const MANIFEST_PATH = 'apps/server/plugins.json'
const SERVER_FILTER = '@meijiji/server'

export interface MarketDeps {
  rootDir: string
  registry?: string
  fetch?: typeof fetch
  /** 执行命令（默认用 spawn 继承输出）；返回退出码 */
  run?: (command: string, args: string[]) => Promise<number>
  log?: (line: string) => void
}

export interface InstalledPlugin {
  id: string
  name: string
  version: string
  description: string
  source: 'builtin' | 'npm'
}

function defaultRun(command: string, args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    // Windows 上 pnpm 是 .cmd 脚本，需要经过 shell；参数都已经校验过，不含 shell 特殊字符
    const child = spawn(command, args, { stdio: 'inherit', shell: process.platform === 'win32' })
    child.on('error', reject)
    child.on('exit', (code) => resolve(code ?? 1))
  })
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'))
}

export async function readManifest(rootDir: string): Promise<PluginPackage[]> {
  const path = join(rootDir, MANIFEST_PATH)
  if (!existsSync(path)) return []
  return parsePluginManifest(await readJson(path))
}

export async function writeManifest(rootDir: string, plugins: PluginPackage[]): Promise<void> {
  const content = {
    $comment: '从 npm 安装的插件，用 pnpm meijiji add / remove 管理，修改后重启生效',
    plugins: [...plugins].sort((a, b) => a.name.localeCompare(b.name)),
  }
  await writeFile(join(rootDir, MANIFEST_PATH), `${JSON.stringify(content, null, 2)}\n`)
}

/** 已安装到 apps/server 的包的 package.json */
async function installedPackageJson(
  rootDir: string,
  name: string,
): Promise<Record<string, unknown> | undefined> {
  const path = join(rootDir, 'apps/server/node_modules', ...name.split('/'), 'package.json')
  if (!existsSync(path)) return undefined
  return (await readJson(path)) as Record<string, unknown>
}

/** 仓库自带的插件（plugins/*）和清单里的 npm 插件 */
export async function listInstalled(rootDir: string): Promise<InstalledPlugin[]> {
  const result: InstalledPlugin[] = []
  const pluginsDir = join(rootDir, 'plugins')
  if (existsSync(pluginsDir)) {
    for (const dir of (await readdir(pluginsDir, { withFileTypes: true })).filter((d) => d.isDirectory())) {
      const path = join(pluginsDir, dir.name, 'package.json')
      if (!existsSync(path)) continue
      const pkg = (await readJson(path)) as Record<string, unknown>
      const id = (pkg.meijiji as { id?: unknown } | undefined)?.id
      if (typeof id !== 'string') continue
      result.push({
        id,
        name: String(pkg.name),
        version: String(pkg.version ?? ''),
        description: String(pkg.description ?? ''),
        source: 'builtin',
      })
    }
  }
  for (const entry of await readManifest(rootDir)) {
    const pkg = await installedPackageJson(rootDir, entry.name)
    const id = (pkg?.meijiji as { id?: unknown } | undefined)?.id
    result.push({
      id: typeof id === 'string' ? id : '?',
      name: entry.name,
      version: String(pkg?.version ?? entry.version ?? '?'),
      description: String(pkg?.description ?? ''),
      source: 'npm',
    })
  }
  return result
}

export async function search(deps: MarketDeps, query: string): Promise<MarketSearchResult> {
  return searchPlugins({ query, registry: deps.registry, fetch: deps.fetch, size: 30 })
}

export async function info(deps: MarketDeps, spec: string): Promise<PackageInfo> {
  const parsed = parsePackageSpec(spec)
  if (!parsed) throw new Error(`包名不合法：${spec}`)
  const pkg = await fetchPackageInfo(parsed.name, {
    version: parsed.version,
    registry: deps.registry,
    fetch: deps.fetch,
  })
  if (!pkg) throw new Error(`npm 上没有找到 ${spec}`)
  return pkg
}

export interface AddOptions {
  /** 没有 meijiji-plugin 关键词也安装 */
  force?: boolean
}

export async function add(
  deps: MarketDeps,
  spec: string,
  options: AddOptions = {},
): Promise<PluginPackage & { id: string }> {
  const log = deps.log ?? console.log
  const run = deps.run ?? defaultRun
  const parsed = parsePackageSpec(spec)
  if (!parsed) throw new Error(`包名不合法：${spec}`)
  const manifest = await readManifest(deps.rootDir)
  if (manifest.some((p) => p.name === parsed.name)) {
    throw new Error(`${parsed.name} 已经安装了；要升级请先 pnpm meijiji remove ${parsed.name}`)
  }

  const pkg = await info(deps, spec)
  const isPlugin = pkg.keywords.includes(PLUGIN_KEYWORD) || pkg.pluginId !== undefined
  if (!isPlugin && !options.force) {
    throw new Error(
      `${pkg.name} 看起来不是 MeiJiJi 插件（没有 ${PLUGIN_KEYWORD} 关键词）。确定要装请加 --force`,
    )
  }
  const installed = await listInstalled(deps.rootDir)
  if (pkg.pluginId) {
    const clash = installed.find((p) => p.id === pkg.pluginId)
    if (clash) throw new Error(`插件 ID ${pkg.pluginId} 和已安装的 ${clash.name} 重复`)
  }

  log(`正在安装 ${pkg.name}@${pkg.version}（${pkg.license ?? '未声明许可证'}）…`)
  log('⚠️ 第三方插件会以 Bot 的全部权限运行，请只安装你信任的插件。')
  const code = await run('pnpm', [
    '--filter',
    SERVER_FILTER,
    'add',
    `${pkg.name}@${parsed.version ?? `^${pkg.version}`}`,
  ])
  if (code !== 0) throw new Error(`pnpm add 失败（退出码 ${code}）`)

  const local = await installedPackageJson(deps.rootDir, pkg.name)
  const version = String(local?.version ?? pkg.version)
  const id = (local?.meijiji as { id?: unknown } | undefined)?.id
  const pluginId = typeof id === 'string' ? id : (pkg.pluginId ?? '?')
  await writeManifest(deps.rootDir, [...manifest, { name: pkg.name, version }])
  return { name: pkg.name, version, id: pluginId }
}

export async function remove(deps: MarketDeps, name: string): Promise<void> {
  const run = deps.run ?? defaultRun
  const parsed = parsePackageSpec(name)
  if (!parsed) throw new Error(`包名不合法：${name}`)
  const manifest = await readManifest(deps.rootDir)
  if (!manifest.some((p) => p.name === parsed.name)) {
    throw new Error(
      `${parsed.name} 不在 ${MANIFEST_PATH} 里（仓库自带的插件请在 apps/server/src/plugins.ts 里移除）`,
    )
  }
  // 先改清单：即使卸载失败，重启后也不会再加载
  await writeManifest(
    deps.rootDir,
    manifest.filter((p) => p.name !== parsed.name),
  )
  const code = await run('pnpm', ['--filter', SERVER_FILTER, 'remove', parsed.name])
  if (code !== 0) throw new Error(`已从清单移除，但 pnpm remove 失败（退出码 ${code}）`)
}

export { DEFAULT_REGISTRY }
