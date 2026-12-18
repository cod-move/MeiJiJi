import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { createPlugin } from './create-plugin'
import { add, info, listInstalled, MANIFEST_PATH, type MarketDeps, remove, search } from './market'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

const usage = `用法：
  pnpm meijiji search [关键词]        在 npm 上搜索插件（关键词 meijiji-plugin）
  pnpm meijiji info <包名>            查看插件信息
  pnpm meijiji add <包名>[@版本]      安装插件，重启后生效（--force 安装没有 meijiji-plugin 关键词的包）
  pnpm meijiji remove <包名>          卸载从 npm 安装的插件，重启后生效
  pnpm meijiji list                   列出已安装的插件
  pnpm create-plugin <插件ID> [--name 显示名称] [--description 说明] [--no-register]

环境变量 NPM_REGISTRY 可以指定 npm 镜像，例如 https://registry.npmmirror.com

示例：
  pnpm meijiji search 天气
  pnpm meijiji add meijiji-plugin-weather
  pnpm create-plugin daily-report --name 日报 --description "每天定时发送群统计"`

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    description: { type: 'string' },
    'no-register': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
})

const [command, ...args] = positionals
const deps: MarketDeps = { rootDir, registry: process.env.NPM_REGISTRY?.trim() || undefined }

async function runCreatePlugin(id: string | undefined) {
  if (!id) {
    console.log(usage)
    process.exit(1)
  }
  const result = await createPlugin({
    rootDir,
    id,
    name: values.name,
    description: values.description,
    register: !values['no-register'],
  })
  console.log(`✅ 已创建插件 ${relative(rootDir, result.dir)}`)
  for (const file of result.files) console.log(`   ${relative(rootDir, file)}`)
  console.log('')
  if (result.registered) {
    console.log('已加入 apps/server 的依赖和插件清单（apps/server/src/plugins.ts）。')
  } else {
    console.log('没有自动注册：请把插件加到 apps/server/package.json 的依赖和 apps/server/src/plugins.ts。')
  }
  console.log('下一步：')
  console.log('  pnpm install')
  console.log(`  pnpm test plugins/${id}`)
}

async function main() {
  switch (command) {
    case 'create-plugin':
      return runCreatePlugin(args[0])
    case 'search': {
      const result = await search(deps, args.join(' '))
      if (result.items.length === 0) return console.log('没有找到插件')
      console.log(
        `找到 ${result.total} 个插件${result.total > result.items.length ? `，显示前 ${result.items.length} 个` : ''}：\n`,
      )
      for (const item of result.items) {
        console.log(`${item.name}@${item.version}`)
        if (item.description) console.log(`  ${item.description}`)
      }
      console.log('\n安装：pnpm meijiji add <包名>')
      return
    }
    case 'info': {
      if (!args[0]) break
      const pkg = await info(deps, args[0])
      console.log(`${pkg.name}@${pkg.version}`)
      if (pkg.description) console.log(pkg.description)
      console.log(`插件 ID：${pkg.pluginId ?? '（未声明）'}`)
      console.log(`许可证：${pkg.license ?? '（未声明）'}`)
      if (pkg.homepage) console.log(`主页：${pkg.homepage}`)
      return
    }
    case 'add': {
      if (!args[0]) break
      const result = await add(deps, args[0], { force: values.force })
      console.log(
        `\n✅ 已安装 ${result.name}@${result.version}（插件 ID：${result.id}），已写入 ${MANIFEST_PATH}`,
      )
      console.log('重启服务后生效；在群里用 /plugins 查看，或到 Web 后台配置。')
      return
    }
    case 'remove': {
      if (!args[0]) break
      await remove(deps, args[0])
      console.log(`\n✅ 已卸载 ${args[0]}，重启服务后生效。插件的数据还保留在数据库里。`)
      return
    }
    case 'list': {
      const list = await listInstalled(rootDir)
      for (const source of ['builtin', 'npm'] as const) {
        const items = list.filter((p) => p.source === source)
        console.log(source === 'builtin' ? '仓库自带的插件：' : `\n从 npm 安装的插件（${MANIFEST_PATH}）：`)
        if (items.length === 0) console.log('  （无）')
        for (const p of items) console.log(`  ${p.id.padEnd(20)} ${p.name}@${p.version}  ${p.description}`)
      }
      return
    }
  }
  console.log(usage)
  process.exit(values.help ? 0 : 1)
}

try {
  await main()
} catch (err) {
  console.error(`❌ ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}
