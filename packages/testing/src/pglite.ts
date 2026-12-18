import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { type PgPool, PostgresStorage, parseInt8 } from '@meijiji/core'

const INT8_OID = 20

/** 把 PGlite 包装成 PostgresStorage 需要的连接池接口。PGlite 只有一个会话，所有“连接”共用它 */
export function pglitePool(db: PGlite, options: { keepOpen?: boolean } = {}): PgPool {
  const query = async (sql: string, params?: unknown[]) => {
    const result = await db.query(sql, params as unknown[] | undefined)
    return { rows: result.rows, rowCount: result.rowCount ?? result.affectedRows, command: result.command }
  }
  return {
    connect: async () => ({ query, release() {} }),
    query,
    async end() {
      if (!options.keepOpen) await db.close()
    },
    async listen(channel, handler) {
      await db.listen(channel, (payload) => handler(payload))
    },
  }
}

/** 新建一个内存里的 PGlite（WASM 版 PostgreSQL）实例 */
export function createPglite(loadDataDir?: Blob): Promise<PGlite> {
  return PGlite.create({ loadDataDir, parsers: { [INT8_OID]: parseInt8 } })
}

/**
 * 用 PGlite 的 PostgresStorage，不需要安装数据库服务。close() 时关闭 PGlite。
 * 启动一个 PGlite 要十几秒；大量测试请用 MEIJIJI_TEST_DB=pglite，测试工具会复用实例。
 */
export async function createPgliteStorage(): Promise<PostgresStorage> {
  return new PostgresStorage({ pool: pglitePool(await createPglite(await cachedDataDir())) })
}

// 第一次初始化数据库（initdb）很慢，把初始化好的数据目录缓存到临时目录，之后从它加载只要一两秒
const DUMP_FILE = join(tmpdir(), `tgp-pglite-${process.version}.tar`)

async function cachedDataDir(): Promise<Blob | undefined> {
  if (existsSync(DUMP_FILE)) return new Blob([readFileSync(DUMP_FILE)])
  const db = await createPglite()
  const dump = await db.dumpDataDir('none')
  await db.close()
  // 多个测试进程可能同时生成，先写临时文件再改名
  const tmp = `${DUMP_FILE}.${process.pid}`
  writeFileSync(tmp, Buffer.from(await dump.arrayBuffer()))
  try {
    renameSync(tmp, DUMP_FILE)
  } catch {
    rmSync(tmp, { force: true })
  }
  return dump
}

let shared: Promise<PGlite> | undefined
/** 正在使用共享实例的存储个数 */
let users = 0
let closeTimer: NodeJS.Timeout | undefined
/** 最后一个使用者关闭后多久关掉共享实例：紧接着的下一个测试还能复用它，测试结束后进程也能正常退出 */
const IDLE_CLOSE_MS = 2000

/**
 * 测试用：同一个测试文件共用一个 PGlite，每次调用先清空所有表，相当于一个全新的数据库。
 * 同一个测试里创建的第二个 Bot 会清掉第一个的数据；需要两个 Bot 共享数据时请显式传 storage。
 * 所有用它的存储都关闭后，共享实例会在 2 秒后关闭（打开着的 PGlite 会让 Node 进程无法退出）。
 */
export async function sharedPgliteStorage(): Promise<PostgresStorage> {
  clearTimeout(closeTimer)
  users++
  let db: PGlite
  try {
    shared ??= (async () => {
      try {
        return await createPglite(await cachedDataDir())
      } catch {
        // 缓存文件损坏（比如 PGlite 升级了版本）：删掉重新生成
        rmSync(DUMP_FILE, { force: true })
        return createPglite(await cachedDataDir())
      }
    })()
    db = await shared
    await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
  } catch (err) {
    shared = undefined
    release()
    throw err
  }
  let released = false
  const pool = pglitePool(db, { keepOpen: true })
  pool.end = async () => {
    if (released) return
    released = true
    release()
  }
  return new PostgresStorage({ pool })
}

function release(): void {
  users--
  if (users > 0) return
  closeTimer = setTimeout(() => {
    const closing = shared
    shared = undefined
    void closing?.then((db) => db.close()).catch(() => {})
  }, IDLE_CLOSE_MS)
  closeTimer.unref()
}
