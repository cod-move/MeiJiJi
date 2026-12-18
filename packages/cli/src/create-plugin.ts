import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

export interface CreatePluginOptions {
  /** 仓库根目录 */
  rootDir: string
  /** 插件 ID：小写字母开头，只含小写字母、数字、短横线，2–32 个字符 */
  id: string
  name?: string
  description?: string
  /** 是否自动加入 apps/server 的依赖和插件清单，默认 true */
  register?: boolean
}

export interface CreatePluginResult {
  dir: string
  files: string[]
  /** 是否已自动注册到 apps/server；为 false 时需要手动注册 */
  registered: boolean
}

const ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/
const RESERVED_IDS = new Set(['core'])
const RESERVED_WORDS = new Set(
  'break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static await implements interface package private protected public'.split(
    ' ',
  ),
)

/** 生成单引号字符串字面量，与项目的 Biome 格式一致 */
function q(value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n')
  // 含单引号但不含双引号时，Biome 会改用双引号
  if (escaped.includes("'") && !escaped.includes('"')) return `"${escaped}"`
  return `'${escaped.replace(/'/g, "\\'")}'`
}

export function validatePluginId(id: string): string | null {
  if (!ID_PATTERN.test(id)) return '插件 ID 只能包含小写字母、数字和短横线，以字母开头，2–32 个字符'
  if (RESERVED_IDS.has(id)) return `${id} 是保留的 ID`
  return null
}

/** my-plugin → myPlugin */
export function toIdentifier(id: string): string {
  const camel = id.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase())
  return RESERVED_WORDS.has(camel) ? `${camel}Plugin` : camel
}

export async function createPlugin(options: CreatePluginOptions): Promise<CreatePluginResult> {
  const { rootDir, id } = options
  const error = validatePluginId(id)
  if (error) throw new Error(error)

  const dir = join(rootDir, 'plugins', id)
  if (existsSync(dir)) throw new Error(`目录已存在：${relative(rootDir, dir)}`)

  const name = options.name?.trim() || id
  const description = options.description?.trim() || `${name}插件`
  const command = id.replace(/-/g, '_')
  const files: Record<string, string> = {
    'package.json': `${JSON.stringify(
      {
        name: `@meijiji/plugin-${id}`,
        version: '0.1.0',
        description,
        type: 'module',
        keywords: ['meijiji-plugin'],
        exports: { '.': './src/index.ts' },
        meijiji: { id },
        dependencies: { '@meijiji/sdk': 'workspace:*' },
        devDependencies: { '@meijiji/testing': 'workspace:*' },
      },
      null,
      2,
    )}\n`,
    'src/index.ts': `import { definePlugin, z } from '@meijiji/sdk'

export default definePlugin({
  id: ${q(id)},
  name: ${q(name)},
  version: '0.1.0',
  description: ${q(description)},
  // 生效的聊天类型；删掉这一行表示所有类型
  scope: ['private', 'group', 'supergroup'],

  // 配置项：每项都必须有默认值。管理员可以在 /settings 菜单里修改
  config: z.object({
    greeting: z.string().min(1).max(100).default('你好').describe('问候语'),
  }),

  setup({ command, config }) {
    command(${q(command)}, { description: ${q(`${name}：打个招呼`)} }, async (ctx) => {
      const cfg = await config.get(ctx)
      await ctx.reply(\`\${cfg.greeting}，\${ctx.from?.first_name ?? '朋友'}！\`)
    })
  },
})
`,
    [`test/${id}.test.ts`]: `import { createTestBot, type TestBot } from '@meijiji/testing'
import { afterEach, describe, expect, it } from 'vitest'
import plugin from '../src'

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

describe(${q(`${id} 插件`)}, () => {
  it('回复问候', async () => {
    t = await createTestBot({ plugins: [plugin] })
    const user = t.user({ first_name: 'Alice' })
    await t.message(t.privateChat(user), user, '/${command}')
    expect(t.lastText()).toBe('你好，Alice！')
  })

  it('问候语可以按聊天配置', async () => {
    t = await createTestBot({ plugins: [plugin] })
    const group = t.group()
    const admin = t.user({ first_name: 'Bob' })
    t.setMember(group.id, admin.id, 'administrator')
    await t.message(group, admin, '/set ${id} greeting 早上好')
    await t.message(group, admin, '/${command}')
    expect(t.lastText()).toBe('早上好，Bob！')
  })
})
`,
    'README.md': `# ${name}

${description}

| 命令 | 说明 |
|---|---|
| \`/${command}\` | 打个招呼 |

开发：\`pnpm test plugins/${id}\`。插件开发指南见仓库的 docs/plugin-guide.md。
`,
  }

  for (const [file, content] of Object.entries(files)) {
    const path = join(dir, file)
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, content, 'utf8')
  }

  const registered = options.register === false ? false : await registerInServer(rootDir, id)
  return { dir, files: Object.keys(files).map((f) => join(dir, f)), registered }
}

/** 把插件加入 apps/server 的依赖和插件清单；文件结构不认识时返回 false */
async function registerInServer(rootDir: string, id: string): Promise<boolean> {
  const pkgPath = join(rootDir, 'apps/server/package.json')
  const listPath = join(rootDir, 'apps/server/src/plugins.ts')
  if (!existsSync(pkgPath) || !existsSync(listPath)) return false

  const list = await readFile(listPath, 'utf8')
  const arrayPattern = /(export const plugins: AnyPlugin\[\] = \[)([^\]]*)(\])/
  const arrayMatch = arrayPattern.exec(list)
  if (!arrayMatch) return false

  const used = new Set(list.match(/\b[A-Za-z_$][\w$]*\b/g) ?? [])
  let identifier = toIdentifier(id)
  if (used.has(identifier)) identifier = `${identifier}Plugin`

  const importLine = `import ${identifier} from '@meijiji/plugin-${id}'`
  // 按模块名排序插入，与 Biome 的 organizeImports 一致
  const lines = list.split('\n')
  const source = (line: string) => /from '([^']+)'/.exec(line)?.[1] ?? ''
  const importIndexes = lines.flatMap((line, i) => (line.startsWith('import ') ? [i] : []))
  const before = importIndexes.find((i) => source(lines[i] ?? '') > `@meijiji/plugin-${id}`)
  lines.splice(before ?? (importIndexes.at(-1) ?? -1) + 1, 0, importLine)
  // 数组可能被格式化成单行或多行（多行时末尾有逗号），统一拆开后按 Biome 的规则重新排版
  const names = [
    ...(arrayMatch[2] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    identifier,
  ]
  const updated = lines.join('\n').replace(arrayPattern, (_, open: string, _items: string, close: string) => {
    const single = `${open}${names.join(', ')}${close}`
    return single.length <= 110 ? single : `${open}\n${names.map((n) => `  ${n},`).join('\n')}\n${close}`
  })

  const pkg = JSON.parse(await readFile(pkgPath, 'utf8')) as { dependencies?: Record<string, string> }
  pkg.dependencies = Object.fromEntries(
    Object.entries({ ...pkg.dependencies, [`@meijiji/plugin-${id}`]: 'workspace:*' }).sort(([a], [b]) =>
      a.localeCompare(b),
    ),
  )

  await writeFile(listPath, updated, 'utf8')
  await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
  return true
}
