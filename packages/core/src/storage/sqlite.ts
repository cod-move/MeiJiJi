import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Storage, StoredJob } from './types'

/**
 * SQLite 存储，基于 Node 内置的 node:sqlite（Node 22.13+），无需编译原生模块。
 * path 传 ':memory:' 时使用内存数据库。
 */
export class SqliteStorage implements Storage {
  private db?: DatabaseSync

  constructor(private readonly path: string) {}

  async init(): Promise<void> {
    if (this.db) return
    if (this.path !== ':memory:') mkdirSync(dirname(this.path), { recursive: true })
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(this.path)
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS kv (
        ns TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        expires_at INTEGER,
        PRIMARY KEY (ns, key)
      );
      CREATE INDEX IF NOT EXISTS kv_expires_at ON kv (expires_at) WHERE expires_at IS NOT NULL;
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        plugin_id TEXT NOT NULL,
        name TEXT NOT NULL,
        payload TEXT NOT NULL,
        run_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS jobs_run_at ON jobs (run_at);
    `)
    this.db = db
  }

  async close(): Promise<void> {
    this.db?.close()
    this.db = undefined
  }

  private get conn(): DatabaseSync {
    if (!this.db) throw new Error('SqliteStorage 尚未初始化，请先调用 init()')
    return this.db
  }

  async kvGet(ns: string, key: string, now: number): Promise<unknown | undefined> {
    const row = this.conn.prepare('SELECT value, expires_at FROM kv WHERE ns = ? AND key = ?').get(ns, key) as
      | { value: string; expires_at: number | null }
      | undefined
    if (!row) return undefined
    if (row.expires_at !== null && row.expires_at <= now) {
      await this.kvDelete(ns, key)
      return undefined
    }
    return JSON.parse(row.value)
  }

  async kvSet(ns: string, key: string, value: unknown, expiresAt: number | null): Promise<void> {
    this.conn
      .prepare(
        `INSERT INTO kv (ns, key, value, expires_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (ns, key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
      )
      .run(ns, key, JSON.stringify(value), expiresAt)
  }

  async kvDelete(ns: string, key: string): Promise<void> {
    this.conn.prepare('DELETE FROM kv WHERE ns = ? AND key = ?').run(ns, key)
  }

  async kvPurgeExpired(now: number): Promise<number> {
    const result = this.conn
      .prepare('DELETE FROM kv WHERE expires_at IS NOT NULL AND expires_at <= ?')
      .run(now)
    return Number(result.changes)
  }

  async jobInsert(job: StoredJob): Promise<void> {
    this.conn
      .prepare('INSERT INTO jobs (id, bot_id, plugin_id, name, payload, run_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(job.id, job.botId, job.pluginId, job.name, JSON.stringify(job.payload ?? null), job.runAt)
  }

  async jobDelete(id: string): Promise<void> {
    this.conn.prepare('DELETE FROM jobs WHERE id = ?').run(id)
  }

  async jobsDue(now: number, limit: number): Promise<StoredJob[]> {
    const rows = this.conn
      .prepare(
        'SELECT id, bot_id, plugin_id, name, payload, run_at FROM jobs WHERE run_at <= ? ORDER BY run_at LIMIT ?',
      )
      .all(now, limit) as Array<{
      id: string
      bot_id: string
      plugin_id: string
      name: string
      payload: string
      run_at: number
    }>
    return rows.map((r) => ({
      id: r.id,
      botId: r.bot_id,
      pluginId: r.plugin_id,
      name: r.name,
      payload: JSON.parse(r.payload),
      runAt: r.run_at,
    }))
  }
}
