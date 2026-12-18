import { MemoryStorage } from '@meijiji/core'
import { definePlugin } from '@meijiji/sdk'
import { describe, expect, it } from 'vitest'
import { createTestBot } from '../src'

const makePlugin = (version: string, log: string[]) =>
  definePlugin({
    id: 'life',
    version,
    setup({ kv }) {
      log.push('setup')
      void kv
    },
    async onInstall({ kv }) {
      log.push('install')
      await kv.global.set('schema', 1)
    },
    async onUpgrade({ kv }, from) {
      log.push(`upgrade:${from}`)
      await kv.global.set('schema', 2)
    },
    onStart: () => {
      log.push('start')
    },
    onStop: () => {
      log.push('stop')
    },
    onEnable: (_ctx, chatId) => {
      log.push(`enable:${chatId}`)
    },
    onDisable: (_ctx, chatId) => {
      log.push(`disable:${chatId}`)
    },
  })

describe('生命周期钩子', () => {
  it('首次加载 onInstall，版本不变不再调用，版本变化 onUpgrade', async () => {
    const storage = new MemoryStorage()
    const log: string[] = []

    const t1 = await createTestBot({ plugins: [makePlugin('1.0.0', log)], storage })
    await t1.dispose()
    const t2 = await createTestBot({ plugins: [makePlugin('1.0.0', log)], storage })
    await t2.dispose()
    const t3 = await createTestBot({ plugins: [makePlugin('1.1.0', log)], storage })
    await t3.dispose()

    expect(log).toEqual(['setup', 'install', 'setup', 'setup', 'upgrade:1.0.0'])
  })

  it('onStart / onStop 只在平台真正启动后成对调用', async () => {
    const log: string[] = []
    const t = await createTestBot({ plugins: [makePlugin('1.0.0', log)] })
    await t.instance.runStartHooks()
    await t.dispose()
    expect(log).toEqual(['setup', 'install', 'start', 'stop'])
  })

  it('启用、停用插件时调用 onEnable / onDisable，状态不变时不重复调用', async () => {
    const log: string[] = []
    const t = await createTestBot({ plugins: [makePlugin('1.0.0', log)] })
    const group = t.group()
    const admin = t.user()
    t.setMember(group.id, admin.id, 'administrator')
    await t.message(group, admin, '/enable life') // 默认已启用
    await t.message(group, admin, '/disable life')
    await t.message(group, admin, '/disable life')
    await t.message(group, admin, '/enable life')
    await t.dispose()
    expect(log.filter((l) => /able/.test(l))).toEqual([`disable:${group.id}`, `enable:${group.id}`])
  })
})
