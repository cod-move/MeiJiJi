import { createTestBot, type TestBot } from '@meijiji/testing'
import { afterEach, describe, expect, it } from 'vitest'
import webhookRelay, { formatGithubEvent } from '../src'

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

const setup = async (publicUrl?: string) => {
  t = await createTestBot({ plugins: [webhookRelay], publicUrl })
  const group = t.group()
  const admin = t.user({ first_name: 'Admin' })
  t.setMember(group.id, admin.id, 'administrator')
  return { group, admin }
}

/** 从 Bot 回复的消息里取出推送地址的路径 */
const lastHookPath = () => {
  const url = /<code>(https:\/\/[^<]+)<\/code>/.exec(t.lastText() ?? '')?.[1]
  if (!url) throw new Error(`回复里没有地址：${t.lastText()}`)
  return new URL(url).pathname
}

describe('webhook-relay 插件', () => {
  it('创建地址后可以推送 JSON 和纯文本', async () => {
    const { group, admin } = await setup()
    await t.message(group, admin, '/webhook new deploy')
    expect(t.lastText()).toContain('已创建推送地址 <b>deploy</b>')
    const path = lastHookPath()
    expect(path).toMatch(/^\/b\/1000\/webhook-relay\/hook\/[\w-]{24}$/)

    const res = await t.request('POST', path, {
      body: { text: '<b>部署完成</b>', parse_mode: 'HTML', silent: true },
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true })
    expect(t.lastCall('sendMessage')).toMatchObject({
      chat_id: group.id,
      text: '<b>部署完成</b>',
      parse_mode: 'HTML',
      disable_notification: true,
    })

    await t.request('POST', path, { body: 'plain text', headers: { 'content-type': 'text/plain' } })
    expect(t.lastText()).toBe('plain text')

    expect((await t.request('POST', path, { body: { nope: 1 } })).status).toBe(400)
    expect((await t.request('POST', path, { body: { text: 'x', parse_mode: 'Markdown' } })).status).toBe(400)
    expect(
      (await t.request('POST', '/b/1000/webhook-relay/hook/unknown', { body: { text: 'x' } })).status,
    ).toBe(404)

    // 停用插件后不再推送
    await t.message(group, admin, '/disable webhook-relay')
    expect((await t.request('POST', path, { body: { text: 'x' } })).status).toBe(403)
  })

  it('群里显示地址的消息 2 分钟后自动删除', async () => {
    const { group, admin } = await setup()
    await t.message(group, admin, '/webhook new')
    const messageId = t.lastMessageId
    expect(t.lastText()).toContain('2 分钟后自动删除')
    await t.advance(2 * 60_000)
    expect(t.lastCall('deleteMessage')).toMatchObject({ chat_id: group.id, message_id: messageId })
  })

  it('列出、删除地址，普通成员不能管理', async () => {
    const { group, admin } = await setup()
    await t.message(group, t.user(), '/webhook new')
    expect(t.lastText()).toContain('权限')

    await t.message(group, admin, '/webhook new a')
    const path = lastHookPath()
    await t.message(group, admin, '/webhook new a')
    expect(t.lastText()).toContain('已经有名为 a')
    await t.message(group, admin, '/webhook list')
    expect(t.lastText()).toContain(path)

    await t.message(group, admin, '/webhook del a')
    expect(t.lastText()).toBe('已删除推送地址 a。')
    expect((await t.request('POST', path, { body: { text: 'x' } })).status).toBe(404)
  })

  it('限流，以及 Bot 被移出群时返回 410', async () => {
    const { group, admin } = await setup()
    await t.message(group, admin, '/webhook new')
    const path = lastHookPath()
    for (let i = 0; i < 20; i++) await t.request('POST', path, { body: { text: `${i}` } })
    expect((await t.request('POST', path, { body: { text: 'more' } })).status).toBe(429)
    await t.advance(60_000)

    t.failOn('sendMessage', 403, 'Forbidden: bot was kicked from the supergroup chat')
    expect((await t.request('POST', path, { body: { text: 'x' } })).status).toBe(410)
  })

  it('推送 GitHub 事件', async () => {
    const { group, admin } = await setup()
    await t.message(group, admin, '/webhook new gh')
    const path = lastHookPath()
    const push = {
      ref: 'refs/heads/main',
      compare: 'https://github.com/o/r/compare/a...b',
      repository: { full_name: 'o/r', html_url: 'https://github.com/o/r' },
      sender: { login: 'alice' },
      commits: [
        { id: 'abcdef1234', url: 'https://github.com/o/r/commit/abcdef1', message: 'fix <bug>\n\ndetails' },
      ],
    }
    await t.request('POST', path, { body: push, headers: { 'x-github-event': 'push' } })
    expect(t.lastCall('sendMessage')).toMatchObject({ parse_mode: 'HTML' })
    expect(t.lastText()).toBe(
      '🔨 <b>alice</b> pushed <a href="https://github.com/o/r/compare/a...b">1 commit</a> to <a href="https://github.com/o/r">o/r</a>:<code>main</code>\n' +
        '• <a href="https://github.com/o/r/commit/abcdef1">abcdef1</a> fix &lt;bug&gt;',
    )

    // GitHub 也可以用表单格式推送
    const form = new URLSearchParams({ payload: JSON.stringify({ zen: 'hi', repository: push.repository }) })
    await t.request('POST', path, {
      body: form.toString(),
      headers: { 'x-github-event': 'ping', 'content-type': 'application/x-www-form-urlencoded' },
    })
    expect(t.lastText()).toBe('✅ GitHub webhook connected: <a href="https://github.com/o/r">o/r</a>')

    t.clearCalls()
    const res = await t.request('POST', path, {
      body: { action: 'labeled' },
      headers: { 'x-github-event': 'issues' },
    })
    expect(await res.json()).toEqual({ ok: true, ignored: true })
    expect(t.callsOf('sendMessage')).toHaveLength(0)
  })

  it('没有配置公网地址时不能创建', async () => {
    const { group, admin } = await setup('')
    await t.message(group, admin, '/webhook new')
    expect(t.lastText()).toContain('没有配置公网地址')
  })
})

describe('formatGithubEvent', () => {
  const repository = { full_name: 'o/r', html_url: 'https://github.com/o/r' }
  it('PR 合并、发布版本', () => {
    expect(
      formatGithubEvent('pull_request', {
        action: 'closed',
        repository,
        sender: { login: 'bob' },
        pull_request: { merged: true, number: 7, title: 'Add x', html_url: 'https://github.com/o/r/pull/7' },
      }),
    ).toBe(
      '🔀 <b>bob</b> merged PR <a href="https://github.com/o/r/pull/7">#7 Add x</a> in <a href="https://github.com/o/r">o/r</a>',
    )
    expect(
      formatGithubEvent('release', {
        action: 'published',
        repository,
        release: { tag_name: 'v1.0.0', name: 'First', html_url: 'https://github.com/o/r/releases/v1.0.0' },
      }),
    ).toBe(
      '🚀 <a href="https://github.com/o/r">o/r</a> released <a href="https://github.com/o/r/releases/v1.0.0">v1.0.0 First</a>',
    )
    expect(formatGithubEvent('push', { ref: 'refs/heads/x', commits: [], repository })).toBeNull()
  })
})
