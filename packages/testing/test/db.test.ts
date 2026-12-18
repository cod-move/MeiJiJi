import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPlatform, MemoryStorage, SqliteStorage } from '@meijiji/core'
import { definePlugin, type Kysely, type Migration } from '@meijiji/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestBot, type TestBot } from '../src'

interface Tables {
  notes_db_items: { id: number; text: string; done: number }
}

const createItems: Migration = {
  async up(db) {
    await db.schema
      .createTable('notes_db_items')
      // autoIncrement() 在 SQLite 和 PostgreSQL 上写法不同，跨数据库的插件请自己生成 ID
      .addColumn('id', 'integer', (c) => c.primaryKey())
      .addColumn('text', 'text', (c) => c.notNull())
      .execute()
  },
}

const addDone: Migration = {
  async up(db) {
    await db.schema
      .alterTable('notes_db_items')
      .addColumn('done', 'integer', (c) => c.notNull().defaultTo(0))
      .execute()
  },
}

let t: TestBot | undefined
let dir: string | undefined
afterEach(async () => {
  await t?.dispose()
  t = undefined
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = undefined
})

describe('插件数据库', () => {
  it('执行迁移后插件可以读写，事务出错会回滚', async () => {
    let db: Kysely<Tables> | undefined
    const plugin = definePlugin({
      id: 'notes-db',
      version: '1.0.0',
      migrations: { '001_items': createItems, '002_done': addDone },
      setup(ctx) {
        db = ctx.db<Tables>()
      },
    })
    t = await createTestBot({ plugins: [plugin] })
    if (!db) throw new Error('db 未初始化')

    await db.insertInto('notes_db_items').values({ id: 1, text: 'a', done: 1 }).execute()
    expect(await db.selectFrom('notes_db_items').selectAll().execute()).toEqual([
      { id: 1, text: 'a', done: 1 },
    ])

    const items = db
    await expect(
      items.transaction().execute(async (trx) => {
        await trx.insertInto('notes_db_items').values({ id: 2, text: 'b', done: 0 }).execute()
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(await items.selectFrom('notes_db_items').select('text').execute()).toEqual([{ text: 'a' }])
  })

  it('重启后只执行新增的迁移，数据保留', async () => {
    dir = await mkdtemp(join(tmpdir(), 'tgp-db-'))
    const file = join(dir, 'test.db')
    const make = (migrations: Record<string, Migration>, onSetup?: (db: Kysely<Tables>) => void) =>
      definePlugin({
        id: 'notes-db',
        version: '1.0.0',
        migrations,
        setup(ctx) {
          onSetup?.(ctx.db<Tables>())
        },
      })

    let db: Kysely<Tables> | undefined
    const t1 = await createTestBot({
      plugins: [make({ '001_items': createItems }, (d) => (db = d))],
      storage: new SqliteStorage(file),
    })
    await db
      ?.insertInto('notes_db_items')
      .values({ id: 1, text: 'kept' } as never)
      .execute()
    await t1.dispose()

    t = await createTestBot({
      plugins: [make({ '001_items': createItems, '002_done': addDone }, (d) => (db = d))],
      storage: new SqliteStorage(file),
    })
    expect(await db?.selectFrom('notes_db_items').selectAll().execute()).toEqual([
      { id: 1, text: 'kept', done: 0 },
    ])
  })

  it('表名不带插件前缀时启动失败', async () => {
    const bad = definePlugin({
      id: 'bad-plugin',
      version: '1.0.0',
      migrations: {
        '001': {
          async up(db) {
            await db.schema.createTable('users').addColumn('id', 'integer').execute()
          },
        },
      },
      setup() {},
    })
    await expect(createTestBot({ plugins: [bad] })).rejects.toThrow('表名必须以 bad_plugin_ 开头：users')
  })

  it('存储不支持 SQL 时，需要数据库的插件启动失败', async () => {
    const plugin = definePlugin({
      id: 'notes-db',
      version: '1.0.0',
      migrations: { '001': createItems },
      setup() {},
    })
    const platform = createPlatform({
      bots: [{ token: '1:x' }],
      plugins: [plugin],
      storage: new MemoryStorage(),
    })
    await expect(platform.init()).rejects.toThrow('当前存储不支持 SQL')
  })
})
