import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createPlugin, toIdentifier, validatePluginId } from '../src/create-plugin'

let root: string
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

const makeRoot = async () => {
  root = await mkdtemp(join(tmpdir(), 'tgp-cli-'))
  await mkdir(join(root, 'apps/server/src'), { recursive: true })
  await writeFile(
    join(root, 'apps/server/package.json'),
    JSON.stringify({ name: '@meijiji/server', dependencies: { '@meijiji/core': 'workspace:*' } }),
  )
  await writeFile(
    join(root, 'apps/server/src/plugins.ts'),
    "import welcome from '@meijiji/plugin-welcome'\nimport type { AnyPlugin } from '@meijiji/sdk'\n\nexport const plugins: AnyPlugin[] = [welcome]\n",
  )
  return root
}

describe('create-plugin', () => {
  it('生成插件文件并注册到 apps/server', async () => {
    const rootDir = await makeRoot()
    const result = await createPlugin({ rootDir, id: 'daily-report', name: '日报' })
    expect(result.registered).toBe(true)
    expect(result.files).toHaveLength(4)

    const source = await readFile(join(rootDir, 'plugins/daily-report/src/index.ts'), 'utf8')
    expect(source).toContain("id: 'daily-report'")
    expect(source).toContain("command('daily_report'")

    const list = await readFile(join(rootDir, 'apps/server/src/plugins.ts'), 'utf8')
    expect(list).toContain("import dailyReport from '@meijiji/plugin-daily-report'")
    expect(list).toContain('[welcome, dailyReport]')

    const pkg = JSON.parse(await readFile(join(rootDir, 'apps/server/package.json'), 'utf8'))
    expect(Object.keys(pkg.dependencies)).toEqual(['@meijiji/core', '@meijiji/plugin-daily-report'])
  })

  it('插件数组是多行格式（末尾有逗号）时也能正确追加', async () => {
    const rootDir = await makeRoot()
    const names = [
      'alpha',
      'bravo',
      'charlie',
      'delta',
      'echo',
      'foxtrot',
      'golf',
      'hotel',
      'india',
      'juliet',
      'kilo',
    ]
    await writeFile(
      join(rootDir, 'apps/server/src/plugins.ts'),
      `import type { AnyPlugin } from '@meijiji/sdk'\n\nexport const plugins: AnyPlugin[] = [\n${names.map((n) => `  ${n},`).join('\n')}\n]\n`,
    )
    await createPlugin({ rootDir, id: 'zulu' })
    const list = await readFile(join(rootDir, 'apps/server/src/plugins.ts'), 'utf8')
    expect(list).toContain(`= [\n${[...names, 'zulu'].map((n) => `  ${n},`).join('\n')}\n]`)
  })

  it('目录已存在或 ID 不合法时报错', async () => {
    const rootDir = await makeRoot()
    await createPlugin({ rootDir, id: 'abc', register: false })
    await expect(createPlugin({ rootDir, id: 'abc' })).rejects.toThrow('目录已存在')
    await expect(createPlugin({ rootDir, id: 'Bad_ID' })).rejects.toThrow('只能包含')
  })

  it('工具函数', () => {
    expect(validatePluginId('core')).toContain('保留')
    expect(validatePluginId('ok-1')).toBeNull()
    expect(toIdentifier('my-cool-plugin')).toBe('myCoolPlugin')
    expect(toIdentifier('new')).toBe('newPlugin')
  })
})
