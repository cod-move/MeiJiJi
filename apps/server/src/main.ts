import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type AiProviderConfig,
  type ClaudeEffort,
  createAiProvider,
  createLogger,
  createPlatform,
  type LoadedPluginPackage,
  type Locale,
  type LogLevel,
  loadPluginPackages,
  type PluginPackage,
  PostgresStorage,
  parsePluginManifest,
  SqliteStorage,
  type Storage,
} from '@meijiji/core'
import { plugins as builtinPlugins } from './plugins'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

try {
  process.loadEnvFile(resolve(rootDir, '.env'))
} catch {
  // 没有 .env 文件时直接使用环境变量
}

const env = process.env
const logger = createLogger({ level: (env.LOG_LEVEL as LogLevel | undefined) ?? 'info' })

const token = env.BOT_TOKEN?.trim()
if (!token) {
  logger.error('缺少 BOT_TOKEN。请把 .env.example 复制为 .env 并填写从 @BotFather 获取的 token')
  process.exit(1)
}

const superusers = (env.SUPERUSERS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .map(Number)
if (superusers.some((id) => !Number.isSafeInteger(id))) {
  logger.error('SUPERUSERS 格式不对：应为英文逗号分隔的数字用户 ID')
  process.exit(1)
}

/** DATABASE：postgres:// 开头用 PostgreSQL，否则当作 SQLite 文件路径 */
const database = env.DATABASE?.trim() || './data/tgp.db'
const isPostgres = /^postgres(ql)?:\/\//i.test(database)
const dbPoolSize = env.DATABASE_POOL_SIZE?.trim() ? Number(env.DATABASE_POOL_SIZE) : undefined
if (dbPoolSize !== undefined && !(Number.isInteger(dbPoolSize) && dbPoolSize >= 2)) {
  logger.error('DATABASE_POOL_SIZE 应为不小于 2 的整数')
  process.exit(1)
}
const storage: Storage = isPostgres
  ? new PostgresStorage({ connectionString: database, max: dbPoolSize, logger: logger.child('db') })
  : new SqliteStorage(database === ':memory:' || isAbsolute(database) ? database : resolve(rootDir, database))
logger.info(`存储：${isPostgres ? 'PostgreSQL' : `SQLite（${database}）`}`)

const httpPort = env.HTTP_PORT?.trim() ? Number(env.HTTP_PORT) : undefined
if (httpPort !== undefined && !(Number.isInteger(httpPort) && httpPort >= 0 && httpPort < 65536)) {
  logger.error(`HTTP_PORT 格式不对：${env.HTTP_PORT}`)
  process.exit(1)
}
const webhook = env.WEBHOOK?.trim().toLowerCase() === 'true'
const publicUrl = env.PUBLIC_URL?.trim() || undefined

/** Web 后台：默认在配置了 HTTP_PORT 和 PUBLIC_URL 时开启；ADMIN=false 关闭 */
const adminSetting = env.ADMIN?.trim().toLowerCase()
const adminEnabled = adminSetting
  ? adminSetting === 'true'
  : httpPort !== undefined && publicUrl !== undefined
const adminDir = resolve(rootDir, env.ADMIN_DIR?.trim() || 'apps/admin/dist')
if (adminEnabled && httpPort === undefined) logger.warn('Web 后台需要 HTTP_PORT 才能从浏览器访问')
if (adminEnabled && !existsSync(resolve(adminDir, 'index.html'))) {
  logger.warn(`没有找到后台页面（${adminDir}），请先运行 pnpm build:admin`)
}

/** AI 服务：AI_PROVIDER 不填则不开启 */
const aiProvider = env.AI_PROVIDER?.trim().toLowerCase()
const effort = env.AI_EFFORT?.trim() || undefined
const aiMaxTokens = env.AI_MAX_TOKENS?.trim() ? Number(env.AI_MAX_TOKENS) : undefined
let ai: ReturnType<typeof createAiProvider> | undefined
if (aiProvider) {
  try {
    if (aiProvider !== 'openai' && aiProvider !== 'anthropic')
      throw new Error('AI_PROVIDER 只能是 openai 或 anthropic')
    if (effort && !['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
      throw new Error('AI_EFFORT 只能是 low、medium、high、xhigh、max')
    }
    if (aiMaxTokens !== undefined && !(Number.isInteger(aiMaxTokens) && aiMaxTokens > 0)) {
      throw new Error('AI_MAX_TOKENS 应为正整数')
    }
    const config: AiProviderConfig = {
      provider: aiProvider,
      apiKey: env.AI_API_KEY?.trim() || undefined,
      baseUrl: env.AI_BASE_URL?.trim() || undefined,
      model: env.AI_MODEL?.trim() || undefined,
      maxTokens: aiMaxTokens,
      effort: effort as ClaudeEffort | undefined,
      fallbacks: env.AI_FALLBACKS?.trim().toLowerCase() !== 'false',
    }
    ai = createAiProvider(config)
    logger.info(`AI 服务：${ai.name} / ${ai.model}`)
  } catch (err) {
    logger.error(`AI 配置有误：${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}

// 从 npm 安装的插件（pnpm meijiji add 写入 apps/server/plugins.json）
const manifestPath = resolve(rootDir, 'apps/server/plugins.json')
let npmPlugins: LoadedPluginPackage[] = []
if (existsSync(manifestPath)) {
  try {
    const packages = parsePluginManifest(JSON.parse(readFileSync(manifestPath, 'utf8')))
    npmPlugins = await loadPluginPackages(packages, (name) => import(name))
    for (const p of npmPlugins)
      logger.info(`已加载 npm 插件：${p.plugin.id}（${p.name}@${p.plugin.version}）`)
  } catch (err) {
    logger.error(
      `插件清单 apps/server/plugins.json 有误：${err instanceof Error ? err.message : String(err)}`,
    )
    process.exit(1)
  }
}
const plugins = [...builtinPlugins, ...npmPlugins.map((p) => p.plugin)]
const pluginPackages: Record<string, PluginPackage> = Object.fromEntries(
  npmPlugins.map((p) => [p.plugin.id, { name: p.name, version: p.plugin.version }]),
)

let platform: ReturnType<typeof createPlatform>
try {
  platform = createPlatform({
    bots: [{ token }],
    plugins,
    storage,
    superusers,
    locale: (env.LOCALE as Locale | undefined) ?? 'zh-CN',
    logger,
    http: httpPort === undefined ? undefined : { port: httpPort, host: env.HTTP_HOST?.trim() || undefined },
    publicUrl,
    webhook,
    ai,
    admin: adminEnabled
      ? {
          staticDir: adminDir,
          loginWidget: env.ADMIN_LOGIN_WIDGET?.trim().toLowerCase() === 'false' ? false : undefined,
          market: {
            packages: pluginPackages,
            registry: env.NPM_REGISTRY?.trim() || undefined,
            search: env.ADMIN_MARKET?.trim().toLowerCase() !== 'false',
          },
        }
      : undefined,
  })
} catch (err) {
  logger.error(`配置有误：${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}

let stopping = false
const shutdown = async (signal: string) => {
  if (stopping) return
  stopping = true
  logger.info(`收到 ${signal}，正在停止…`)
  await platform.stop()
  process.exit(0)
}
process.once('SIGINT', () => void shutdown('SIGINT'))
process.once('SIGTERM', () => void shutdown('SIGTERM'))

try {
  await platform.start()
} catch (err) {
  logger.error('启动失败', err)
  await platform.stop().catch(() => {})
  process.exit(1)
}

if (adminEnabled && publicUrl)
  logger.info(`Web 后台：${publicUrl}/admin/（私聊 Bot 发送 /admin 获取登录链接）`)
