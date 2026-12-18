import { matchLocale } from '@meijiji/core'
import { definePlugin, type PluginI18n } from '@meijiji/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestBot, type TestBot } from '../src'

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

describe('matchLocale', () => {
  it('先精确匹配，再按主语言匹配', () => {
    const available = ['zh-CN', 'en', 'pt-BR']
    expect(matchLocale('EN', available)).toBe('en')
    expect(matchLocale('en-US', available)).toBe('en')
    expect(matchLocale('zh-hans', available)).toBe('zh-CN')
    expect(matchLocale('pt', available)).toBe('pt-BR')
    expect(matchLocale('ja', available)).toBeUndefined()
    expect(matchLocale(undefined, available)).toBeUndefined()
  })
})

describe('平台内置提示的语言', () => {
  it('私聊跟随用户的 Telegram 语言，群里默认用平台语言', async () => {
    t = await createTestBot({ plugins: [] })
    const user = t.user({ language_code: 'en-US' })
    await t.message(t.privateChat(user), user, '/help')
    expect(t.lastText()).toMatch(/^Available commands:/)

    await t.message(t.group(), user, '/help')
    expect(t.lastText()).toMatch(/^可用命令：/)
  })

  it('/lang 设置聊天语言，auto 恢复自动', async () => {
    t = await createTestBot({ plugins: [] })
    const group = t.group()
    const admin = t.user()
    t.setMember(group.id, admin.id, 'administrator')

    await t.message(group, admin, '/lang en')
    expect(t.lastText()).toBe('✅ Language of this chat set to en')
    await t.message(group, admin, '/help')
    expect(t.lastText()).toMatch(/^Available commands:/)

    await t.message(group, admin, '/lang xx')
    expect(t.lastText()).toContain('Unsupported language: xx')

    await t.message(group, admin, '/lang auto')
    expect(t.lastText()).toBe('✅ 已恢复自动选择语言')

    await t.message(group, t.user(), '/lang en')
    expect(t.lastText()).toContain('需要管理员权限')
  })

  it('平台默认语言可以改成英文', async () => {
    t = await createTestBot({ plugins: [], locale: 'en' })
    await t.message(t.group(), t.user(), '/help')
    expect(t.lastText()).toMatch(/^Available commands:/)
  })
})

describe('插件 i18n', () => {
  let i18n: PluginI18n | undefined
  const plugin = definePlugin({
    id: 'greet',
    version: '1.0.0',
    locales: {
      'zh-CN': { hi: '你好 {name}', onlyZh: '只有中文' },
      en: { hi: 'Hi {name}' },
      ja: { hi: 'こんにちは {name}' },
    },
    setup(ctx) {
      i18n = ctx.i18n
      ctx.command('hi', (c) => c.reply(ctx.i18n.t(c, 'hi', { name: c.from?.first_name ?? '' })))
    },
  })

  it('按 ctx 的语言选文本；插件独有的语言也能用 /lang 选', async () => {
    t = await createTestBot({ plugins: [plugin] })
    const user = t.user({ first_name: 'Ann', language_code: 'en' })
    await t.message(t.privateChat(user), user, '/hi')
    expect(t.lastText()).toBe('Hi Ann')

    const group = t.group()
    t.setMember(group.id, user.id, 'creator')
    await t.message(group, user, '/hi')
    expect(t.lastText()).toBe('你好 Ann')

    await t.message(group, user, '/lang ja')
    await t.message(group, user, '/hi')
    expect(t.lastText()).toBe('こんにちは Ann')
    expect(await i18n?.chatLocale(group.id)).toBe('ja')
  })

  it('缺少的文本回退到默认语言，完全没有时返回 key', async () => {
    t = await createTestBot({ plugins: [plugin] })
    expect(i18n?.t('en', 'onlyZh')).toBe('只有中文')
    expect(i18n?.t('fr', 'hi', { name: 'X' })).toBe('你好 X')
    expect(i18n?.t('en', 'missing')).toBe('missing')
    expect(i18n?.locales).toEqual(['zh-CN', 'en', 'ja'])
  })
})
