import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createLogger,
  createPlatform,
  type Locale,
  type LogLevel,
  MemoryStorage,
  SqliteStorage,
} from '@tgp/core'
import { plugins } from './plugins'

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

const database = env.DATABASE?.trim() || './data/tgp.db'
const storage =
  database === ':memory:'
    ? new MemoryStorage()
    : new SqliteStorage(isAbsolute(database) ? database : resolve(rootDir, database))

const platform = createPlatform({
  bots: [{ token }],
  plugins,
  storage,
  superusers,
  locale: (env.LOCALE as Locale | undefined) ?? 'zh-CN',
  logger,
})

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
