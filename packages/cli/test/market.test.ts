import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { add, listInstalled, MANIFEST_PATH, readManifest, remove } from '../src/market'

let root: string
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

const registry: Record<string, unknown> = {
  'meijiji-plugin-weather': {
    'dist-tags': { latest: '1.2.0' },
    versions: { '1.2.0': { keywords: ['meijiji-plugin'], meijiji: { id: 'weather' }, license: 'MIT' } },
  },
  'left-pad': { 'dist-tags': { latest: '1.3.0' }, versions: { '1.3.0': { keywords: [] } } },
  'meijiji-plugin-clash': {
    'dist-tags': { latest: '1.0.0' },
    versions: { '1.0.0': { keywords: ['meijiji-plugin'], meijiji: { id: 'welcome' } } },
  },
}
const fakeFetch = (async (url: string) => {
  const name = decodeURIComponent(url.split('/').pop() ?? '')
  return name in registry ? Response.json(registry[name]) : new Response('', { status: 404 })
}) as typeof fetch

const setup = async () => {
  root = await mkdtemp(join(tmpdir(), 'tgp-market-'))
  await mkdir(join(root, 'apps/server'), { recursive: true })
  await mkdir(join(root, 'plugins/welcome'), { recursive: true })
  await writeFile(
    join(root, 'plugins/welcome/package.json'),
    JSON.stringify({
      name: '@meijiji/plugin-welcome',
      version: '0.1.0',
      description: '欢迎',
      meijiji: { id: 'welcome' },
    }),
  )
  const commands: string[][] = []
  /** 假的 pnpm：add 时在 node_modules 里放一个 package.json */
  const run = async (command: string, args: string[]) => {
    commands.push([command, ...args])
    if (args[2] === 'add') {
      const name = (args[3] as string).replace(/@[^@]*$/, '')
      const dir = join(root, 'apps/server/node_modules', name)
      await mkdir(dir, { recursive: true })
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({ name, version: '1.2.3', description: '天气预报', meijiji: { id: 'weather' } }),
      )
    }
    return 0
  }
  return { deps: { rootDir: root, fetch: fakeFetch, run, log: () => {} }, commands }
}

describe('pnpm meijiji', () => {
  it('add 安装并写入清单，list 列出，remove 卸载', async () => {
    const { deps, commands } = await setup()
    const result = await add(deps, 'meijiji-plugin-weather')
    expect(result).toEqual({ name: 'meijiji-plugin-weather', version: '1.2.3', id: 'weather' })
    expect(commands).toEqual([
      ['pnpm', '--filter', '@meijiji/server', 'add', 'meijiji-plugin-weather@^1.2.0'],
    ])
    expect(await readManifest(root)).toEqual([{ name: 'meijiji-plugin-weather', version: '1.2.3' }])
    expect(JSON.parse(await readFile(join(root, MANIFEST_PATH), 'utf8')).$comment).toContain('重启')

    expect(await listInstalled(root)).toEqual([
      {
        id: 'welcome',
        name: '@meijiji/plugin-welcome',
        version: '0.1.0',
        description: '欢迎',
        source: 'builtin',
      },
      {
        id: 'weather',
        name: 'meijiji-plugin-weather',
        version: '1.2.3',
        description: '天气预报',
        source: 'npm',
      },
    ])

    await expect(add(deps, 'meijiji-plugin-weather')).rejects.toThrow('已经安装了')

    await remove(deps, 'meijiji-plugin-weather')
    expect(commands.at(-1)).toEqual([
      'pnpm',
      '--filter',
      '@meijiji/server',
      'remove',
      'meijiji-plugin-weather',
    ])
    expect(await readManifest(root)).toEqual([])
    await expect(remove(deps, 'meijiji-plugin-weather')).rejects.toThrow('不在')
  })

  it('拒绝不合法的包名、不存在的包、不是插件的包和 ID 冲突', async () => {
    const { deps, commands } = await setup()
    await expect(add(deps, 'x; rm -rf /')).rejects.toThrow('包名不合法')
    await expect(add(deps, 'nope')).rejects.toThrow('没有找到')
    await expect(add(deps, 'left-pad')).rejects.toThrow('--force')
    await expect(add(deps, 'meijiji-plugin-clash')).rejects.toThrow(
      '插件 ID welcome 和已安装的 @meijiji/plugin-welcome 重复',
    )
    expect(commands).toEqual([])

    await add(deps, 'left-pad@1.3.0', { force: true })
    expect(commands).toEqual([['pnpm', '--filter', '@meijiji/server', 'add', 'left-pad@1.3.0']])
  })

  it('pnpm 失败时报错，不写清单', async () => {
    const { deps } = await setup()
    await expect(add({ ...deps, run: async () => 1 }, 'meijiji-plugin-weather')).rejects.toThrow(
      'pnpm add 失败',
    )
    expect(await readManifest(root)).toEqual([])
  })
})
