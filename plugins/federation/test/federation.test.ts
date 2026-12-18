import admin from '@meijiji/plugin-admin'
import { createTestBot, type TestBot } from '@meijiji/testing'
import { afterEach, describe, expect, it } from 'vitest'
import federation from '../src'

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

/** 创建联盟，两个群加入 */
const setup = async () => {
  t = await createTestBot({ plugins: [admin, federation] })
  const owner = t.user({ first_name: 'Owner' })
  const g1 = t.group({ title: '一群' })
  const g2 = t.group({ title: '二群' })
  for (const g of [g1, g2]) t.setMember(g.id, owner.id, 'creator')

  await t.message(t.privateChat(owner), owner, '/newfed 反广告联盟')
  const id = /ID：<code>([0-9a-f]{12})<\/code>/.exec(t.lastText() ?? '')?.[1] ?? ''
  expect(id).toHaveLength(12)
  for (const g of [g1, g2]) {
    await t.message(g, owner, `/joinfed ${id}`)
    expect(t.lastText()).toBe('✅ 本群已加入联盟「反广告联盟」，联盟封禁会在本群生效。')
  }
  return { owner, g1, g2, id }
}

const bansOf = (userId: number) =>
  t
    .callsOf('banChatMember')
    .filter((c) => c.payload.user_id === userId)
    .map((c) => c.payload.chat_id)

describe('federation 插件', () => {
  it('创建、加入要求群主、查看信息、退出', async () => {
    const { owner, g1, id } = await setup()
    const g3 = t.group()
    const adminUser = t.user()
    t.setMember(g3.id, adminUser.id, 'administrator')
    await t.message(g3, adminUser, `/joinfed ${id}`)
    expect(t.lastText()).toBe('只有群主可以让群加入或退出联盟')
    await t.message(g1, owner, `/joinfed ${id}`)
    expect(t.lastText()).toContain('已经在联盟「反广告联盟」里了')
    await t.message(g1, owner, '/newfed x')
    expect(t.lastText()).toBe('请在私聊中使用这个命令')

    await t.message(g1, owner, '/fedinfo')
    expect(t.lastText()).toContain('成员群：2 个')
    await t.message(g1, owner, '/leavefed')
    expect(t.lastText()).toBe('本群已退出联盟「反广告联盟」')
    await t.message(t.privateChat(owner), owner, `/fedinfo ${id}`)
    expect(t.lastText()).toContain('成员群：1 个')
  })

  it('联盟管理员封禁会同步到所有群，被封的人进群或发言会被自动移出', async () => {
    const { owner, g1, g2, id } = await setup()
    const mod = t.user({ first_name: 'Mod' })
    const spammer = t.user({ first_name: 'Spammer' })

    // 普通人不能封禁
    await t.message(g1, mod, `/fban ${spammer.id}`)
    expect(t.lastText()).toBe('只有联盟「反广告联盟」的创建者或管理员可以这样做')
    // 只有创建者能设管理员
    await t.message(g1, mod, `/fpromote ${mod.id}`)
    expect(t.lastText()).toBe('只有联盟创建者可以这样做')
    await t.reply(g1, owner, '/fpromote', await t.message(g1, mod, 'hi'))
    expect(t.lastText()).toBe('Mod 已成为联盟「反广告联盟」的管理员')
    await t.message(g2, owner, '/fadmins')
    expect(t.lastText()).toBe('联盟「反广告联盟」的管理员：\n• Owner（创建者）\n• Mod')

    await t.message(g1, mod, `/fban ${owner.id}`)
    expect(t.lastText()).toBe('不能封禁联盟创建者或管理员')
    await t.reply(g1, mod, '/fban 发广告', await t.message(g1, spammer, '加我微信'))
    expect(t.lastText()).toBe('⛔ Spammer 已被联盟「反广告联盟」封禁\n原因：发广告\n已在 2/2 个群生效')
    expect(bansOf(spammer.id).sort()).toEqual([g1.id, g2.id].sort())
    await t.message(g1, mod, `/fban ${spammer.id} 发广告和诈骗`)
    expect(t.lastText()).toBe('已更新 Spammer 的封禁原因：发广告和诈骗')

    // 后加入联盟的群：被封的人发言时自动移出并删除消息
    const g3 = t.group()
    t.setMember(g3.id, owner.id, 'creator')
    await t.message(g3, owner, `/joinfed ${id}`)
    t.clearCalls()
    await t.message(g3, spammer, '又来了')
    expect(bansOf(spammer.id)).toEqual([g3.id])
    expect(t.callsOf('deleteMessage')).toHaveLength(1)
    expect(t.lastText()).toBe('⛔ Spammer 已被联盟「反广告联盟」封禁，已自动移出。')

    // 进群也会被移出；没被封的人不受影响
    t.clearCalls()
    const fine = t.user()
    await t.newMembers(g2, [spammer, fine])
    expect(bansOf(spammer.id)).toEqual([g2.id])
    expect(bansOf(fine.id)).toEqual([])

    await t.reply(g1, mod, '/fedcheck', await t.message(g1, fine, 'x'))
    expect(t.lastText()).toContain('没有被联盟「反广告联盟」封禁')
    await t.message(g1, mod, `/fedcheck ${spammer.id}`)
    expect(t.lastText()).toContain('原因：发广告和诈骗')

    await t.message(g2, mod, `/funban ${spammer.id}`)
    expect(t.lastText()).toBe('✅ Spammer 已被联盟「反广告联盟」解除封禁（3/3 个群）')
    expect(t.callsOf('unbanChatMember')).toHaveLength(3)
    await t.message(g2, mod, `/funban ${spammer.id}`)
    expect(t.lastText()).toContain('没有被联盟「反广告联盟」封禁')
  })

  it('联盟管理员用 /ban 永久封禁会同步，临时封禁和普通群管不会', async () => {
    const { owner, g1, g2 } = await setup()
    const groupAdmin = t.user()
    t.setMember(g1.id, groupAdmin.id, 'administrator')
    const a = t.user({ first_name: 'A' })
    const b = t.user({ first_name: 'B' })
    const c = t.user({ first_name: 'C' })

    await t.message(g1, owner, `/ban ${a.id} 刷屏`)
    expect(bansOf(a.id).sort()).toEqual([g1.id, g2.id].sort())
    await t.message(g1, owner, `/fedcheck ${a.id}`)
    expect(t.lastText()).toContain('原因：刷屏')

    await t.message(g1, owner, `/ban ${b.id} 1h`)
    expect(bansOf(b.id)).toEqual([g1.id])
    await t.message(g1, groupAdmin, `/ban ${c.id}`)
    expect(bansOf(c.id)).toEqual([g1.id])

    // 群里关掉同步
    await t.message(g1, owner, '/set federation syncModeration false')
    const d = t.user()
    await t.message(g1, owner, `/ban ${d.id}`)
    expect(bansOf(d.id)).toEqual([g1.id])

    await t.message(g2, owner, `/unban ${a.id}`)
    expect(t.callsOf('unbanChatMember').map((x) => x.payload.chat_id)).toContain(g1.id)
    await t.message(g2, owner, `/fedcheck ${a.id}`)
    expect(t.lastText()).toContain('没有被联盟')
  })

  it('申诉：发给创建者，通过后解封并通知', async () => {
    const { owner, g1, id } = await setup()
    const user = t.user({ first_name: 'U' })
    const dm = t.privateChat(user)
    await t.message(g1, owner, `/fban ${user.id} 误封`)

    await t.message(dm, user, '/fedcheck')
    expect(t.lastText()).toContain(`• 「反广告联盟」<code>${id}</code>：误封`)
    await t.message(dm, user, `/appeal ${id}`)
    expect(t.lastText()).toContain('用法')
    await t.message(dm, user, `/appeal ${id} 我是被误封的 <b>`)
    expect(t.lastText()).toBe('申诉已发送给联盟创建者，请耐心等待。')
    const toOwner = t
      .callsOf('sendMessage')
      .filter((c) => c.payload.chat_id === owner.id)
      .at(-1)
    expect(toOwner?.payload.text).toContain('我是被误封的 &lt;b&gt;')
    await t.message(dm, user, `/appeal ${id} 再申诉一次`)
    expect(t.lastText()).toBe('你最近已经申诉过了，请 24 小时后再试')

    // 只有联盟管理员能处理
    const buttons = toOwner?.payload.reply_markup.inline_keyboard[0]
    const accept = buttons[0].callback_data
    await t.callback(t.privateChat(user), user, accept, 1)
    expect(t.lastCall('answerCallbackQuery')).toMatchObject({ show_alert: true })

    await t.callback(t.privateChat(owner), owner, accept, 1)
    expect(t.lastCall('answerCallbackQuery')?.text).toBe('✅ 已解除封禁（2/2 个群）')
    expect(t.sentTexts()).toContain('你在联盟「反广告联盟」的申诉已通过，封禁已解除。')
    await t.callback(t.privateChat(owner), owner, accept, 1)
    expect(t.lastCall('answerCallbackQuery')?.text).toBe('这条申诉已经处理过了')
  })

  it('删除联盟需要创建者确认', async () => {
    const { owner, g1, id } = await setup()
    const other = t.user()
    await t.message(t.privateChat(other), other, `/delfed ${id}`)
    expect(t.lastText()).toBe('只有联盟创建者可以这样做')
    await t.message(t.privateChat(owner), owner, `/delfed ${id}`)
    await t.callback(t.privateChat(owner), owner, `fed:del:${id}`, t.lastMessageId)
    expect(t.lastCall('editMessageText')?.text).toBe('联盟「反广告联盟」已删除')
    await t.message(g1, owner, '/fedinfo')
    expect(t.lastText()).toBe('这个群还没有加入任何联盟')
  })
})

describe('federation 后台数据', () => {
  it('列出本群所在联盟的封禁；只有联盟管理员能在后台解除', async () => {
    const { owner, g1, g2 } = await setup()
    const spammer = t.user({ first_name: 'Spammer' })
    await t.reply(g1, owner, '/fban 发广告', await t.message(g1, spammer, 'buy now'))
    const view = t.instance.dataViews.find((d) => d.plugin.id === 'federation' && d.view.id === 'bans')?.view
    if (!view?.remove) throw new Error('没有 bans 视图')

    const page = await view.list(g2.id, { offset: 0, limit: 10 })
    expect(page.total).toBe(1)
    expect(page.items[0]).toEqual({
      key: String(spammer.id),
      values: { user: `Spammer（${spammer.id}）`, reason: '发广告', by: 'Owner', at: t.time },
    })
    expect((await view.list(g2.id, { offset: 0, limit: 10, query: 'nobody' })).total).toBe(0)
    expect((await view.list(t.group().id, { offset: 0, limit: 10 })).total).toBe(0)

    const stranger = { id: 999, name: 'Stranger' }
    await expect(view.remove(g2.id, String(spammer.id), stranger)).rejects.toThrow(
      '只有联盟创建者和联盟管理员',
    )

    t.clearCalls()
    expect(await view.remove(g2.id, String(spammer.id), { id: owner.id, name: 'Owner' })).toBe(true)
    const unbanned = t.callsOf('unbanChatMember').map((c) => c.payload.chat_id)
    expect(unbanned.sort()).toEqual([g1.id, g2.id].sort())
    expect(await view.remove(g2.id, String(spammer.id), { id: owner.id, name: 'Owner' })).toBe(false)
  })
})
